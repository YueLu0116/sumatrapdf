/* Copyright 2026 the SumatraPDF project authors (see AUTHORS file).
   License: GPLv3 */

enum class AIChatBackend {
    Claude,
    Grok,
    Codex,
    AntiGravity,
    CustomAPI,
#if OS_WIN && !defined(SUMATRA_NG)
    DeepSeek,
#endif
    None,
};

constexpr int kAIChatProviderCount = (int)AIChatBackend::None;
