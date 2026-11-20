// Miravo's bounds checks run before Snap7 dereferences request parameters.
// Apache-2.0; no dependency on native struct packing or host byte order.
#ifndef MIRAVO_S7_REQUEST_VALIDATION_H
#define MIRAVO_S7_REQUEST_VALIDATION_H
#include <cstdint>

static inline int miravo_s7_word(const uint8_t* p) {
    return (static_cast<int>(p[0]) << 8) | p[1];
}
static inline bool miravo_s7_validate_packet(const uint8_t* p, int size, int pduLimit) {
    if (size < 10 || size > 4096 || p[0] != 0x32) return false;
    const int parameters = miravo_s7_word(p + 6);
    const int dataSize = miravo_s7_word(p + 8);
    if (parameters < 1 || 10 + parameters + dataSize != size) return false;
    const auto* params = p + 10;
    if (p[1] == 7) {
        // Keep standard SZL identity/CPU-status discovery and read-clock support.
        // Other administrative operations are outside this DB simulator's scope.
        if ((parameters != 8 && parameters != 12) || params[0] != 0 ||
            params[1] != 1 || params[2] != 0x12 || params[3] != parameters - 4) return false;
        if (params[5] == 0x44) {
            if (params[6] == 1) return size >= 26; // ID + index at fixed offset 22
            return params[6] == 2;
        }
        if (params[5] == 0x47) return params[6] == 1;
        return params[5] == 0x45; // Password service returns refusal, no payload reads.
    }
    if (p[1] != 1) return false;
    if (params[0] == 0xf0) return parameters == 8 && dataSize == 0;
    const bool write = params[0] == 5;
    if (params[0] != 4 && !write) return false;
    // A job must fit the negotiated PDU, as its answer must.
    if (size > pduLimit || parameters < 2) return false;
    // Like an S7-1500, the negotiated PDU bounds the item count, not Snap7's 20-item default.
    const int count = params[1];
    if (count < 1 || parameters != 2 + 12 * count) return false;
    if (!write && dataSize != 0) return false;
    int cursor = 10 + parameters;
    int response = 14;
    for (int i = 0; i < count; ++i) {
        const auto* item = params + 2 + i * 12;
        if (item[0] != 0x12 || item[1] != 10 || item[2] != 0x10) return false;
        const int elements = miravo_s7_word(item + 4);
        int width = 0;
        switch (item[3]) {
            case 1: case 2: case 3: width = 1; break;
            case 4: case 5: case 0x1c: case 0x1d: width = 2; break;
            case 6: case 7: case 8: width = 4; break;
            default: return false;
        }
        const int bytes = elements * width;
        if (elements < 1 || (item[3] == 1 && elements != 1)) return false;
        if (!write) {
            response += 4 + bytes + ((i < count - 1) ? bytes % 2 : 0);
            if (response > pduLimit || response > 4096) return false;
            continue;
        }
        if (cursor + 4 > size) return false;
        const int transport = p[cursor + 1];
        if (transport != 3 && transport != 4 && transport != 5 && transport != 7 && transport != 9) return false;
        const int encoded = miravo_s7_word(p + cursor + 2);
        const bool bits = transport != 3 && transport != 7 && transport != 9;
        if (bits && encoded % 8 != 0) return false;
        const int length = bits ? encoded / 8 : encoded;
        if (length != bytes || cursor + 4 + length > size) return false;
        cursor += 4 + length;
        if (i < count - 1 && length % 2) ++cursor;
    }
    // Some clients pad the final odd byte, others omit the unneeded fill byte.
    return !write || cursor == size || (cursor + 1 == size && p[cursor] == 0);
}
#endif
