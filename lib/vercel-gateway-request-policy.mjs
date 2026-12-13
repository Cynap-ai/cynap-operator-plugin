// Generated from the backend AI Gateway request policy. Do not edit.
export const GATEWAY_ZERO_DATA_RETENTION = true;
export const GATEWAY_ZDR_REFUSAL = 'no_zdr_providers_available';
function record(value) {
    if (value === null || typeof value !== 'object') return undefined;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    return value;
}
export function withGatewayRequestPolicy(body) {
    const request = record(body);
    if (!request) throw new TypeError('AI Gateway request body must be an object');
    const options = request.providerOptions === undefined ? {} : record(request.providerOptions);
    if (!options) throw new TypeError('AI Gateway providerOptions must be an object');
    const gateway = options.gateway === undefined ? {} : record(options.gateway);
    if (!gateway) throw new TypeError('AI Gateway providerOptions.gateway must be an object');
    return {
        ...request,
        providerOptions: {
            ...options,
            gateway: {
                ...gateway,
                zeroDataRetention: GATEWAY_ZERO_DATA_RETENTION,
                disallowPromptTraining: true
            }
        }
    };
}
export function assertGatewayZdr(body) {
    const request = record(body);
    const options = record(request?.providerOptions);
    if (record(options?.gateway)?.zeroDataRetention !== GATEWAY_ZERO_DATA_RETENTION) {
        throw new TypeError('AI Gateway request does not require zero data retention');
    }
    const model = request?.model;
    if (typeof model !== 'string' || !model.trim()) {
        throw new TypeError('AI Gateway request requires a model');
    }
    return model;
}
export function isGatewayZdrRefusal(status, payload) {
    if (status !== 400) return false;
    const body = record(payload);
    return body?.type === GATEWAY_ZDR_REFUSAL || record(body?.error)?.type === GATEWAY_ZDR_REFUSAL;
}
export function parseGatewayError(text) {
    try {
        return JSON.parse(text);
    } catch  {
        return null;
    }
}
