// Miravo bridge: Apache-2.0. Linked Snap7 sources: LGPL-3.0-or-later.
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include "snap7_libmain.h"

#ifdef _WIN32
#define EXPORT extern "C" __declspec(dllexport)
#else
#define EXPORT extern "C" __attribute__((visibility("default")))
#endif

namespace {
constexpr int MaxBytes = 65536;
constexpr size_t MaxQueue = 64;
using Clock = std::chrono::steady_clock;
struct Request {
    int32_t operation, db, start, size, wordlen;
    unsigned char data[MaxBytes];
};
static_assert(sizeof(Request) == 20 + MaxBytes, "Unexpected bridge ABI");
struct Pending {
    Request request{};
    Clock::time_point deadline;
    bool done = false;
    int result = 1;
};
struct Bridge {
    S7Object server = 0;
    std::mutex mutex;
    std::condition_variable changed;
    std::deque<std::shared_ptr<Pending>> queue;
    std::shared_ptr<Pending> active;
    bool stopping = false;
};

int S7API transact(void* user, int, int operation, PS7Tag tag, void* data) {
    auto* bridge = static_cast<Bridge*>(user);
    // Snap7 reports element count: normalize supported DB word lengths to bytes.
    // Bits use a byte containing 0/1, and Start remains a bit address.
    if (!tag || !data || tag->Area != S7AreaDB || tag->DBNumber < 1 ||
        tag->DBNumber > 65535 || tag->Start < 0 || tag->Size < 1 ||
        tag->Size > MaxBytes || (operation != 0 && operation != 1)) return 1;
    int width = 0;
    switch (tag->WordLen) {
        case S7WLBit: case S7WLByte: case S7WLChar: width = 1; break;
        case S7WLWord: case S7WLInt: width = 2; break;
        case S7WLDWord: case S7WLDInt: case S7WLReal: width = 4; break;
        default: return 1;
    }
    if (tag->Size > MaxBytes / width || (tag->WordLen == S7WLBit && tag->Size != 1)) return 1;
    const int size = tag->Size * width;
    const auto deadline = Clock::now() + std::chrono::milliseconds(300);
    auto pending = std::make_shared<Pending>();
    pending->deadline = deadline;
    pending->request.operation = operation;
    pending->request.db = tag->DBNumber;
    pending->request.start = tag->Start;
    pending->request.size = size;
    pending->request.wordlen = tag->WordLen;
    if (operation == 1) std::memcpy(pending->request.data, data, size);
    std::unique_lock<std::mutex> lock(bridge->mutex);
    if (bridge->stopping || bridge->queue.size() >= MaxQueue || Clock::now() >= deadline) return 1;
    bridge->queue.push_back(pending);
    bridge->changed.wait_until(lock, deadline, [&] { return pending->done || bridge->stopping; });
    if (!pending->done) {
        // JS never sees an expired queued write, so timeout cannot mutate runtime later.
        pending->done = true;
        pending->result = 1;
        return 1;
    }
    if (pending->result == 0 && operation == 0) std::memcpy(data, pending->request.data, size);
    return pending->result;
}
}

EXPORT void* miravo_s7_create() {
    try {
        auto bridge = std::make_unique<Bridge>();
        bridge->server = Srv_Create();
        if (!bridge->server) return nullptr;
        return bridge.release();
    } catch (...) { return nullptr; }
}
EXPORT int miravo_s7_start(void* handle, const char* host, int port) {
    auto* bridge = static_cast<Bridge*>(handle);
    if (!bridge || !host || port < 1 || port > 65535) return -1;
    uint16_t localPort = static_cast<uint16_t>(port);
    int maxClients = 64;
    int result = Srv_SetParam(bridge->server, p_u16_LocalPort, &localPort);
    if (!result) result = Srv_SetParam(bridge->server, p_i32_MaxClients, &maxClients);
    if (!result) result = Srv_SetRWAreaCallback(bridge->server, transact, bridge);
    if (!result) result = Srv_StartTo(bridge->server, host);
    return result;
}
// A successful take owns the mutex until finish. JS must finish in finally and
// cannot await. This admits one synchronous runtime transaction before deadline.
EXPORT int miravo_s7_take(void* handle, void* output) {
    auto* bridge = static_cast<Bridge*>(handle);
    if (!bridge || !output || !bridge->mutex.try_lock()) return 0;
    while (!bridge->queue.empty()) {
        auto pending = bridge->queue.front();
        bridge->queue.pop_front();
        if (pending->done) continue;
        if (bridge->stopping || Clock::now() >= pending->deadline) {
            pending->done = true;
            pending->result = 1;
            bridge->changed.notify_all();
            continue;
        }
        bridge->active = pending;
        std::memcpy(output, &pending->request, sizeof(Request));
        return 1;
    }
    bridge->mutex.unlock();
    return 0;
}
EXPORT void miravo_s7_finish(void* handle, int result, const void* data) {
    auto* bridge = static_cast<Bridge*>(handle);
    auto pending = bridge->active;
    if (result == 0 && pending->request.operation == 0 && data)
        std::memcpy(pending->request.data, data, pending->request.size);
    pending->result = result;
    pending->done = true;
    bridge->active.reset();
    bridge->mutex.unlock();
    bridge->changed.notify_all();
}
EXPORT int miravo_s7_clients(void* handle) {
    auto* bridge = static_cast<Bridge*>(handle);
    int status = 0, cpu = 0, clients = 0;
    if (bridge) Srv_GetStatus(bridge->server, status, cpu, clients);
    return clients;
}
EXPORT void miravo_s7_destroy(void* handle) {
    auto* bridge = static_cast<Bridge*>(handle);
    if (!bridge) return;
    {
        std::lock_guard<std::mutex> lock(bridge->mutex);
        bridge->stopping = true;
    }
    bridge->changed.notify_all();
    Srv_Stop(bridge->server);
    Srv_Destroy(bridge->server);
    delete bridge;
}
