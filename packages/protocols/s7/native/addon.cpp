// Miravo Node-API binding: Apache-2.0.
#include <node_api.h>
#include <cstdint>
#include <new>
#include "node-api-windows.h"

extern "C" {
void* miravo_s7_create();
int miravo_s7_start(void*, const char*, int);
int miravo_s7_take(void*, void*);
void miravo_s7_finish(void*, int, const void*);
int miravo_s7_clients(void*);
void miravo_s7_destroy(void*);
}
namespace {
constexpr size_t MaxBytes = 65536;
const napi_type_tag HandleTag = {0x1388f82437d34a94ULL, 0xb164f6e311cc0917ULL};
struct Handle { void* bridge; bool active = false; };
void close(Handle* handle) {
    if (!handle->bridge) return;
    if (handle->active) miravo_s7_finish(handle->bridge, 1, nullptr);
    handle->active = false;
    miravo_s7_destroy(handle->bridge);
    handle->bridge = nullptr;
}
void finalize(napi_env, void* data, void*) {
    auto* handle = static_cast<Handle*>(data);
    close(handle);
    delete handle;
}
napi_value fail(napi_env env, const char* message) {
    napi_throw_error(env, nullptr, message);
    return nullptr;
}
bool buffer(napi_env env, napi_value value, size_t minimum, void** data) {
    bool valid = false;
    size_t length = 0;
    return napi_is_buffer(env, value, &valid) == napi_ok && valid &&
        napi_get_buffer_info(env, value, data, &length) == napi_ok && length >= minimum;
}
napi_value create(napi_env env, napi_callback_info) {
    napi_value result;
    if (napi_create_object(env, &result) != napi_ok) return nullptr;
    auto* handle = new (std::nothrow) Handle{miravo_s7_create()};
    if (!handle || !handle->bridge) {
        delete handle;
        return fail(env, "Cannot allocate S7 server. Free memory and retry.");
    }
    if (napi_type_tag_object(env, result, &HandleTag) != napi_ok ||
        napi_wrap(env, result, handle, finalize, nullptr, nullptr) != napi_ok) {
        finalize(env, handle, nullptr);
        return fail(env, "Cannot initialize S7 native handle. Restart Miravo.");
    }
    return result;
}
enum Operation { Start, Take, Finish, Clients, Destroy };
napi_value invoke(napi_env env, napi_callback_info info) {
    napi_value args[3], result;
    size_t count = 3;
    void* operationData = nullptr;
    if (napi_get_cb_info(env, info, &count, args, nullptr, &operationData) != napi_ok) return nullptr;
    const auto operation = *static_cast<const Operation*>(operationData);
    bool tagged = false;
    Handle* handle = nullptr;
    if (count < 1 || napi_check_object_type_tag(env, args[0], &HandleTag, &tagged) != napi_ok ||
        !tagged || napi_unwrap(env, args[0], reinterpret_cast<void**>(&handle)) != napi_ok || !handle)
        return fail(env, "Invalid S7 native handle. Create a server before using it.");
    if (!handle->bridge && operation != Destroy)
        return fail(env, "S7 server is closed. Create a new server.");
    // Allocate the return value before take locks the transaction mutex.
    if (operation != Finish && napi_get_boolean(env, true, &result) != napi_ok) return nullptr;
    if (operation == Take) {
        void* output = nullptr;
        if (handle->active || count != 2 || !buffer(env, args[1], 20 + MaxBytes, &output))
            return fail(env, "Invalid S7 request buffer or unfinished request. Finish before taking again.");
        napi_value empty;
        if (napi_get_boolean(env, false, &empty) != napi_ok) return nullptr;
        handle->active = miravo_s7_take(handle->bridge, output) != 0;
        return handle->active ? result : empty;
    }
    if (operation == Finish) {
        void* data = nullptr;
        int32_t status = 1;
        const bool valid = count == 3 && napi_get_value_int32(env, args[1], &status) == napi_ok &&
            (status == 0 || status == 1) && buffer(env, args[2], MaxBytes, &data);
        if (!handle->active) return fail(env, "No S7 request is active. Take a request before finishing.");
        miravo_s7_finish(handle->bridge, valid ? status : 1, valid ? data : nullptr);
        handle->active = false;
        if (!valid) return fail(env, "Invalid S7 response buffer or status. Request rejected.");
        if (napi_get_boolean(env, true, &result) != napi_ok) return nullptr;
    } else if (operation == Destroy) {
        close(handle);
    } else if (handle->active) {
        return fail(env, "An S7 transaction is active. Finish it before another operation.");
    } else if (operation == Start) {
        char host[256];
        size_t length = 0;
        int32_t port = 0;
        if (count != 3 || napi_get_value_string_utf8(env, args[1], host, sizeof(host), &length) != napi_ok ||
            length == 0 || length >= sizeof(host) - 1 ||
            napi_get_value_int32(env, args[2], &port) != napi_ok || port < 1 || port > 65535)
            return fail(env, "Invalid S7 bind address or port. Use an address and port 1-65535.");
        const int status = miravo_s7_start(handle->bridge, host, port);
        if (napi_create_int32(env, status, &result) != napi_ok) return nullptr;
    } else {
        if (napi_create_int32(env, miravo_s7_clients(handle->bridge), &result) != napi_ok) return nullptr;
    }
    return result;
}
}
NAPI_MODULE_INIT() {
    if (!initializeNodeApi()) return nullptr;
    static const Operation operations[] = {Start, Take, Finish, Clients, Destroy};
    const char* names[] = {"start", "take", "finish", "clients", "destroy"};
    napi_value function;
    if (napi_create_function(env, "create", NAPI_AUTO_LENGTH, create, nullptr, &function) != napi_ok ||
        napi_set_named_property(env, exports, "create", function) != napi_ok) return nullptr;
    for (size_t index = 0; index < 5; ++index) {
        if (napi_create_function(env, names[index], NAPI_AUTO_LENGTH, invoke,
            const_cast<Operation*>(&operations[index]), &function) != napi_ok ||
            napi_set_named_property(env, exports, names[index], function) != napi_ok) return nullptr;
    }
    return exports;
}
