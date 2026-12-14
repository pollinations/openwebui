import { PINNED_MODELS, PROMPT_SUGGESTIONS } from "./ui-defaults.js";

const SUBSCRIPTION = "7725a3f5-6483-4079-ba51-a317aa4fc09e";
export const ENVIRONMENT = `/subscriptions/${SUBSCRIPTION}/resourceGroups/rg-openwebui-production/providers/Microsoft.App/managedEnvironments/cae-openwebui`;
export const IMAGE = "ghcr.io/open-webui/open-webui:v0.11.4";
export const STORAGE_ACCOUNT = "stopenwebuisweden";

// One Container Apps environment in Sweden Central, next to both databases.
// It reaches them through private endpoints, so their firewalls never need
// this app's address.
export const TARGETS = {
    production: {
        app: "openwebui",
        resourceGroup: "rg-openwebui-production",
        container: "openwebui-production",
        WEBUI_URL: "https://openwebui.pollinations.app",
        GEN_URL: "https://gen.pollinations.ai/v1",
        ENTER_URL: "https://enter.pollinations.ai",
        MCP_URL: "https://mcp.pollinations.ai/",
        API_TYPE: "chat_completions",
        MODEL_IDS: [],
        OAUTH_CLIENT_ID: "pk_NVZ2LTQeblbbw1P8",
    },
    staging: {
        app: "openwebui-staging",
        resourceGroup: "rg-openwebui-staging",
        container: "openwebui-staging",
        WEBUI_URL:
            "https://openwebui-staging.braverock-ffa107ac.swedencentral.azurecontainerapps.io",
        GEN_URL: "https://staging.gen.pollinations.ai/v1",
        ENTER_URL: "https://staging.enter.pollinations.ai",
        // No production MCP connection in the staging instance.
        MCP_URL: "",
        API_TYPE: "responses",
        MODEL_IDS: [],
        OAUTH_CLIENT_ID: "pk_sF4w5mlijzIgoCeh",
    },
};

/**
 * Open WebUI with Pollinations as its only login provider. The consent-minted
 * sk_ is forwarded to gen.pollinations.ai per user (auth_type system_oauth),
 * so every chat is paid from the signed-in user's own wallet.
 *
 * All state lives in Postgres (DATABASE_URL, which also hosts the pgvector
 * store) and in Blob Storage (uploads), so a replaced replica loses nothing.
 */
export function settings(t) {
    return {
        WEBUI_URL: t.WEBUI_URL,
        // Only the app itself may make credentialed cross-origin requests, over
        // HTTP and Socket.IO. The upstream default "*" echoes any Origin with
        // credentials allowed, and every *.pollinations.app site is same-site
        // with this host, so the session cookie goes along with its requests.
        CORS_ALLOW_ORIGIN: t.WEBUI_URL,
        VECTOR_DB: "pgvector",
        // Uploads go to Blob Storage with the app's managed identity: no key.
        STORAGE_PROVIDER: "azure",
        AZURE_STORAGE_ENDPOINT: `https://${STORAGE_ACCOUNT}.blob.core.windows.net`,
        AZURE_STORAGE_CONTAINER_NAME: t.container,

        // Login: Pollinations OAuth 2.1 (code + PKCE S256, public client).
        // OAUTH_CLIENT_SECRET must stay empty: authlib then uses token auth
        // "none" and sends client_id in the body, which /api/oauth/token needs.
        ENABLE_OAUTH_SIGNUP: "true",
        OAUTH_PROVIDER_NAME: "Pollinations",
        OAUTH_CLIENT_ID: t.OAUTH_CLIENT_ID,
        OAUTH_CLIENT_SECRET: "",
        OAUTH_CODE_CHALLENGE_METHOD: "S256",
        OPENID_PROVIDER_URL: `${t.ENTER_URL}/.well-known/oauth-authorization-server`,
        OPENID_REDIRECT_URI: `${t.WEBUI_URL}/oauth/oidc/callback`,
        // computer and connectors let tools reach the user's Computer and
        // connected accounts; the user ticks them on the consent screen.
        OAUTH_SCOPES: "profile computer connectors",
        OAUTH_USERNAME_CLAIM: "name",
        OAUTH_EMAIL_CLAIM: "email",
        OAUTH_PICTURE_CLAIM: "picture",
        OAUTH_AUTHORIZE_PARAMS: JSON.stringify({ expiry: 365, budget: 20 }),
        OAUTH_MERGE_ACCOUNTS_BY_EMAIL: "true",
        OAUTH_AUTO_REDIRECT: "true",
        // Pollinations is the only way in.
        ENABLE_LOGIN_FORM: "false",
        ENABLE_PASSWORD_AUTH: "false",
        ENABLE_SIGNUP: "false",
        // Anyone with a Pollinations account may chat; they pay with their own pollen.
        DEFAULT_USER_ROLE: "user",
        // Models fetched from a connection have no row in the model table, and
        // get_filtered_models() shows unconfigured models to admins only. Without
        // this every non-admin gets an empty model picker.
        BYPASS_MODEL_ACCESS_CONTROL: "true",
        // The picker lists the whole catalog (300+ entries, media models
        // included). ui-defaults.js pins a few everyday models and opens new
        // chats on the cheap default; the rest keeps gen's order. Seeded once:
        // see the README for existing installs.
        DEFAULT_MODELS: PINNED_MODELS[0],
        DEFAULT_PINNED_MODELS: PINNED_MODELS.join(","),
        DEFAULT_PROMPT_SUGGESTIONS: JSON.stringify(PROMPT_SUGGESTIONS),
        // This is a shared host: no "share to Open WebUI Community" button
        // (it uploads chats to openwebui.com), and no blind-comparison arena.
        ENABLE_COMMUNITY_SHARING: "false",
        ENABLE_EVALUATION_ARENA_MODELS: "false",
        // Titles, tags and follow-ups need text, even when the chat model generates media.
        // Non-reasoning on purpose: gpt-5-nano spent 256-1024 reasoning tokens and
        // 3-12 s per title/tags/follow-up call. Seed value only; the live value is
        // the `task.model.external` row in the config table.
        TASK_MODEL_EXTERNAL: "openai/gpt-5.4-nano",

        // Model backend: gen.pollinations.ai, bearer = the user's OAuth sk_.
        ENABLE_OLLAMA_API: "false",
        ENABLE_RESPONSES_API_STATEFUL: "false",
        OPENAI_API_BASE_URLS: t.GEN_URL,
        OPENAI_API_KEYS: "",
        OPENAI_API_CONFIGS: JSON.stringify({
            0: {
                enable: true,
                auth_type: "system_oauth",
                key: "",
                prefix_id: "",
                api_type: t.API_TYPE,
                model_ids: t.MODEL_IDS,
                connection_type: "external",
                tags: [],
            },
        }),

        // Open WebUI injects its own builtin tools (time, chat history, ask_user)
        // into every request that originates from its UI, unless the model says
        // otherwise. Models fetched from a connection have no row in the model
        // table, so utils/models.py applies this default metadata to them
        // wholesale. Without it every chat carries tool specs, which managed
        // agents and community models that do not support tool calling reject.
        // The MCP tool server below is unaffected: it is opt-in per chat.
        DEFAULT_MODEL_METADATA: JSON.stringify({
            capabilities: { builtin_tools: false },
        }),

        // Pollinations MCP as a tool server, on the same per-user consent key as
        // the model connection above: generation from a tool call is billed to
        // the signed-in user, and getBalance reports their own wallet.
        // access_grants is required — without it the server is admin-only.
        // Both of these are seeded into the DB only on a first boot with an
        // empty config table; afterwards the stored row wins and editing this
        // does nothing (Config.seed_defaults inserts missing keys only).
        TOOL_SERVER_CONNECTIONS: JSON.stringify(
            t.MCP_URL
                ? [
                      {
                          url: t.MCP_URL,
                          path: "",
                          type: "mcp",
                          auth_type: "system_oauth",
                          key: "",
                          config: {
                              enable: true,
                              access_grants: [
                                  {
                                      principal_type: "user",
                                      principal_id: "*",
                                      permission: "read",
                                  },
                              ],
                          },
                          info: {
                              id: "pollinations",
                              name: "Pollinations",
                              description:
                                  "Generate images, video, audio, text and embeddings from your own wallet.",
                          },
                      },
                  ]
                : [],
        ),

        // RAG embeds with the bundled SentenceTransformers model, not gen.
        // The RAG, image and audio subsystems all authenticate with a single
        // static key rather than the per-user OAuth token the chat connection
        // uses, so pointing them at gen would bill every user's documents to
        // one wallet. Local embedding keeps that off a shared budget; the cost
        // is a ~90 MB model download onto the ephemeral disk after a restart.
        ENABLE_VERSION_UPDATE_CHECK: "false",

        // Cache the gen /v1/models fetch per user. The upstream default is 1 s,
        // so every page load refetched and rebuilt the ~360-model list, which
        // took 6-8 s on the 0.5 vCPU instance and gated the whole page.
        MODELS_CACHE_TTL: "300",
    };
}

/** The Container App, in the shape `az containerapp create --yaml` takes. */
export function containerApp(t, secrets) {
    const env = Object.entries(settings(t)).map(([name, value]) => ({
        name,
        value: String(value),
    }));
    env.push(
        { name: "WEBUI_SECRET_KEY", secretRef: "webui-secret-key" },
        { name: "DATABASE_URL", secretRef: "database-url" },
    );
    const probe = (type, path, failureThreshold) => ({
        type,
        httpGet: { path, port: 8080 },
        periodSeconds: 10,
        failureThreshold,
    });
    return {
        location: "swedencentral",
        identity: { type: "SystemAssigned" },
        properties: {
            environmentId: ENVIRONMENT,
            workloadProfileName: "Consumption",
            configuration: {
                activeRevisionsMode: "Single",
                ingress: {
                    external: true,
                    targetPort: 8080,
                    transport: "auto",
                },
                secrets: [
                    {
                        name: "webui-secret-key",
                        value: secrets.WEBUI_SECRET_KEY,
                    },
                    { name: "database-url", value: secrets.DATABASE_URL },
                ],
            },
            template: {
                containers: [
                    {
                        name: "openwebui",
                        image: IMAGE,
                        resources: { cpu: 1, memory: "2Gi" },
                        env,
                        // First boot runs migrations and loads the embedding model.
                        // /health always answers once the server runs; /ready also needs
                        // finished startup and a working database, so traffic waits for both.
                        probes: [
                            probe("Startup", "/health", 60),
                            probe("Liveness", "/health", 6),
                            probe("Readiness", "/ready", 3),
                        ],
                    },
                ],
                // One replica: Open WebUI keeps websocket state in memory.
                scale: { minReplicas: 1, maxReplicas: 1 },
            },
        },
    };
}
