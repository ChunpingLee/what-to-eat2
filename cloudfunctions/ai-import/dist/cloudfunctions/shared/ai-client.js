"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AiClientError = void 0;
exports.resolveAiConfig = resolveAiConfig;
exports.extractJsonPayload = extractJsonPayload;
exports.createOpenAiCompatibleClient = createOpenAiCompatibleClient;
const https_json_1 = require("./https-json");
const service_quota_1 = require("./service-quota");
class AiClientError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'AiClientError';
    }
}
exports.AiClientError = AiClientError;
function parseThinkingType(value) {
    const normalized = value?.trim().toLowerCase();
    return normalized === 'enabled' || normalized === 'disabled' ? normalized : undefined;
}
function parseReasoningEffort(value) {
    const normalized = value?.trim().toLowerCase();
    return normalized === 'low' || normalized === 'medium' || normalized === 'high' || normalized === 'max'
        ? normalized
        : undefined;
}
function resolveAiConfig(env = process.env) {
    const apiBase = env.AI_API_BASE?.trim().replace(/\/+$/, '');
    const apiKey = env.AI_API_KEY?.trim();
    if (!apiBase || !apiKey)
        return undefined;
    const textModel = env.AI_TEXT_MODEL?.trim() || 'gpt-4o-mini';
    const visionModel = env.AI_VISION_MODEL?.trim() || textModel;
    const thinkingType = parseThinkingType(env.AI_THINKING);
    const reasoningEffort = parseReasoningEffort(env.AI_REASONING_EFFORT);
    return {
        apiBase,
        apiKey,
        visionModel,
        textModel,
        dailyBudgetLimit: (0, service_quota_1.parseDailyBudgetLimit)(env.AI_DAILY_BUDGET_LIMIT, 200),
        ...(thinkingType ? { thinkingType } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
    };
}
function extractJsonPayload(content) {
    const trimmed = content.trim();
    if (!trimmed)
        throw new AiClientError('AI_UNAVAILABLE', 'Empty AI response');
    try {
        return JSON.parse(trimmed);
    }
    catch {
        // Fall through to fenced or embedded JSON extraction.
    }
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
        try {
            return JSON.parse(fenced[1].trim());
        }
        catch {
            // Fall through to brace scan.
        }
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try {
            return JSON.parse(trimmed.slice(start, end + 1));
        }
        catch {
            // Fall through to error.
        }
    }
    throw new AiClientError('AI_UNAVAILABLE', 'Malformed AI JSON response');
}
function messageContentFromCompletion(body) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new AiClientError('AI_UNAVAILABLE', 'Invalid AI response payload');
    }
    const choices = body.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
        throw new AiClientError('AI_UNAVAILABLE', 'Missing AI completion choices');
    }
    const first = choices[0];
    const content = first?.message?.content;
    if (typeof content === 'string')
        return content;
    if (Array.isArray(content)) {
        return content
            .map(part => (typeof part === 'object' && part !== null && typeof part.text === 'string'
            ? part.text
            : ''))
            .join('\n');
    }
    throw new AiClientError('AI_UNAVAILABLE', 'Missing AI message content');
}
function completionFinishReason(body) {
    if (typeof body !== 'object' || body === null || Array.isArray(body))
        return undefined;
    const choices = body.choices;
    if (!Array.isArray(choices) || choices.length === 0)
        return undefined;
    const reason = choices[0]?.finish_reason;
    return typeof reason === 'string' && reason ? reason : undefined;
}
function extractProviderErrorCode(body) {
    if (typeof body !== 'object' || body === null || Array.isArray(body))
        return undefined;
    const record = body;
    const nested = typeof record.error === 'object' && record.error !== null && !Array.isArray(record.error)
        ? record.error.code
        : undefined;
    const candidate = nested ?? record.code;
    if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        return trimmed ? trimmed.slice(0, 64) : undefined;
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return String(candidate).slice(0, 64);
    }
    return undefined;
}
function createOpenAiCompatibleClient({ config, postJson = (0, https_json_1.createHttpsJsonPost)(), timeoutMs = 15_000, }) {
    if (!config.apiBase.trim() || !config.apiKey.trim()) {
        throw new AiClientError('AI_NOT_CONFIGURED', 'AI service is not configured');
    }
    const endpoint = `${config.apiBase.replace(/\/+$/, '')}/chat/completions`;
    return {
        async completeJson({ model, messages, maxTokens = 1200 }) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const response = await postJson(endpoint, {
                    headers: { authorization: `Bearer ${config.apiKey}` },
                    body: JSON.stringify({
                        model,
                        messages,
                        temperature: 0.1,
                        max_tokens: maxTokens,
                        ...(config.thinkingType ? { thinking: { type: config.thinkingType } } : {}),
                        ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
                    }),
                    signal: controller.signal,
                });
                if (!response.ok) {
                    const errorBody = await response.json().catch(() => undefined);
                    const providerCode = extractProviderErrorCode(errorBody);
                    console.error({
                        event: 'AI_HTTP_FAILED',
                        statusCode: response.statusCode,
                        ...(providerCode ? { providerCode } : {}),
                        model,
                    });
                    throw new AiClientError('AI_UNAVAILABLE', 'AI service temporarily unavailable');
                }
                const payload = await response.json();
                const finishReason = completionFinishReason(payload);
                try {
                    return extractJsonPayload(messageContentFromCompletion(payload));
                }
                catch (error) {
                    if (error instanceof AiClientError) {
                        console.error({
                            event: 'AI_COMPLETION_INVALID',
                            model,
                            ...(finishReason ? { finishReason } : {}),
                            message: error.message,
                        });
                    }
                    throw error;
                }
            }
            catch (error) {
                if (error instanceof AiClientError)
                    throw error;
                if (error instanceof Error && error.name === 'AbortError') {
                    throw new AiClientError('AI_TIMEOUT', 'AI service timed out');
                }
                throw new AiClientError('AI_UNAVAILABLE', 'AI service temporarily unavailable');
            }
            finally {
                clearTimeout(timer);
            }
        },
    };
}
