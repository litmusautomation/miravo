#pragma once
#ifdef _WIN32
#include <windows.h>
#include <mutex>
// Bun standalone executables export Node-API from the host executable.
static decltype(&::napi_check_object_type_tag) host_napi_check_object_type_tag;
static decltype(&::napi_create_function) host_napi_create_function;
static decltype(&::napi_create_int32) host_napi_create_int32;
static decltype(&::napi_create_object) host_napi_create_object;
static decltype(&::napi_get_boolean) host_napi_get_boolean;
static decltype(&::napi_get_buffer_info) host_napi_get_buffer_info;
static decltype(&::napi_get_cb_info) host_napi_get_cb_info;
static decltype(&::napi_get_value_int32) host_napi_get_value_int32;
static decltype(&::napi_get_value_string_utf8) host_napi_get_value_string_utf8;
static decltype(&::napi_is_buffer) host_napi_is_buffer;
static decltype(&::napi_set_named_property) host_napi_set_named_property;
static decltype(&::napi_throw_error) host_napi_throw_error;
static decltype(&::napi_type_tag_object) host_napi_type_tag_object;
static decltype(&::napi_unwrap) host_napi_unwrap;
static decltype(&::napi_wrap) host_napi_wrap;
static bool resolveNodeApi() {
    const auto host = GetModuleHandleW(nullptr);
    host_napi_check_object_type_tag = reinterpret_cast<decltype(host_napi_check_object_type_tag)>(GetProcAddress(host, "napi_check_object_type_tag"));
    if (!host_napi_check_object_type_tag) return false;
    host_napi_create_function = reinterpret_cast<decltype(host_napi_create_function)>(GetProcAddress(host, "napi_create_function"));
    if (!host_napi_create_function) return false;
    host_napi_create_int32 = reinterpret_cast<decltype(host_napi_create_int32)>(GetProcAddress(host, "napi_create_int32"));
    if (!host_napi_create_int32) return false;
    host_napi_create_object = reinterpret_cast<decltype(host_napi_create_object)>(GetProcAddress(host, "napi_create_object"));
    if (!host_napi_create_object) return false;
    host_napi_get_boolean = reinterpret_cast<decltype(host_napi_get_boolean)>(GetProcAddress(host, "napi_get_boolean"));
    if (!host_napi_get_boolean) return false;
    host_napi_get_buffer_info = reinterpret_cast<decltype(host_napi_get_buffer_info)>(GetProcAddress(host, "napi_get_buffer_info"));
    if (!host_napi_get_buffer_info) return false;
    host_napi_get_cb_info = reinterpret_cast<decltype(host_napi_get_cb_info)>(GetProcAddress(host, "napi_get_cb_info"));
    if (!host_napi_get_cb_info) return false;
    host_napi_get_value_int32 = reinterpret_cast<decltype(host_napi_get_value_int32)>(GetProcAddress(host, "napi_get_value_int32"));
    if (!host_napi_get_value_int32) return false;
    host_napi_get_value_string_utf8 = reinterpret_cast<decltype(host_napi_get_value_string_utf8)>(GetProcAddress(host, "napi_get_value_string_utf8"));
    if (!host_napi_get_value_string_utf8) return false;
    host_napi_is_buffer = reinterpret_cast<decltype(host_napi_is_buffer)>(GetProcAddress(host, "napi_is_buffer"));
    if (!host_napi_is_buffer) return false;
    host_napi_set_named_property = reinterpret_cast<decltype(host_napi_set_named_property)>(GetProcAddress(host, "napi_set_named_property"));
    if (!host_napi_set_named_property) return false;
    host_napi_throw_error = reinterpret_cast<decltype(host_napi_throw_error)>(GetProcAddress(host, "napi_throw_error"));
    if (!host_napi_throw_error) return false;
    host_napi_type_tag_object = reinterpret_cast<decltype(host_napi_type_tag_object)>(GetProcAddress(host, "napi_type_tag_object"));
    if (!host_napi_type_tag_object) return false;
    host_napi_unwrap = reinterpret_cast<decltype(host_napi_unwrap)>(GetProcAddress(host, "napi_unwrap"));
    if (!host_napi_unwrap) return false;
    host_napi_wrap = reinterpret_cast<decltype(host_napi_wrap)>(GetProcAddress(host, "napi_wrap"));
    if (!host_napi_wrap) return false;
    return true;
}
static bool initializeNodeApi() {
    static std::once_flag once;
    static bool ready = false;
    std::call_once(once, [] { ready = resolveNodeApi(); });
    return ready;
}
#define napi_check_object_type_tag host_napi_check_object_type_tag
#define napi_create_function host_napi_create_function
#define napi_create_int32 host_napi_create_int32
#define napi_create_object host_napi_create_object
#define napi_get_boolean host_napi_get_boolean
#define napi_get_buffer_info host_napi_get_buffer_info
#define napi_get_cb_info host_napi_get_cb_info
#define napi_get_value_int32 host_napi_get_value_int32
#define napi_get_value_string_utf8 host_napi_get_value_string_utf8
#define napi_is_buffer host_napi_is_buffer
#define napi_set_named_property host_napi_set_named_property
#define napi_throw_error host_napi_throw_error
#define napi_type_tag_object host_napi_type_tag_object
#define napi_unwrap host_napi_unwrap
#define napi_wrap host_napi_wrap
#else
static bool initializeNodeApi() { return true; }
#endif
