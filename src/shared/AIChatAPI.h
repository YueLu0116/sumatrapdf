struct AIChatTabState;

// Stable credential IDs and defaults for OpenAI-compatible providers.
// Resolve the settings field on each use because gSettings can be reloaded.
struct AIChatAPIInfo {
    Str id;
    CustomAI Settings::* field;
    Str defaultURL;
    Str keyEnv;
    Str models;

    CustomAI& Config() const;
};

AIChatProvider* GetAPIChatProvider(AIChatBackend backend);
bool AIChatStartAPI(MainWindow* win, Str input, Str model);
struct AIChatAPIRequest;
AIChatAPIRequest* AIChatNewAPIRequestSync(const AIChatAPIInfo& api, Str message, Str& error,
                                          const CustomAI* draft = nullptr);
#if OS_WIN && !defined(SUMATRA_NG)
bool AIChatAPIConfigured(const AIChatAPIInfo& api);
TempStr AIChatSavedAPIKeyTemp(const AIChatAPIInfo& api);
bool AIChatSaveAPISettings(const AIChatAPIInfo& api, const CustomAI& settings, bool saveKey, Str& error);
bool AIChatDeleteAPIKey(const AIChatAPIInfo& api);
#endif
bool AIChatRunAPIRequestSync(AIChatAPIRequest* request, Str& text, Str& error);
void AIChatReleaseAPIRequest(AIChatAPIRequest* request);
bool AIChatRunAPISync(const AIChatAPIInfo& api, Str message, Str& text, Str& error);
void AIChatCancelAPI(AIChatTabState* state);
void AIChatFinishAPI(AIChatTabState* state);
void AIChatResetAPI(AIChatTabState* state);
