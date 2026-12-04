"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createHttpsJsonFetch = createHttpsJsonFetch;
exports.createHttpsJsonPost = createHttpsJsonPost;
const node_https_1 = require("node:https");
const nativeRequester = (url, options, onResponse) => (0, node_https_1.request)(url, options, onResponse);
const nativePostRequester = (url, options, onResponse) => (0, node_https_1.request)(url, options, onResponse);
const MAX_POST_RESPONSE_BYTES = 2 * 1024 * 1024;
function createHttpsJsonFetch(requester = nativeRequester) {
    return (input, { signal }) => new Promise((resolve, reject) => {
        const request = requester(input, { method: 'GET', signal }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
            response.on('error', reject);
            response.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                resolve({
                    ok: response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300,
                    async json() { return JSON.parse(body); },
                });
            });
        });
        request.once('error', reject);
        request.end();
    });
}
function createHttpsJsonPost(requester = nativePostRequester) {
    return (input, { headers, body, signal }) => new Promise((resolve, reject) => {
        let settled = false;
        const fail = (error) => {
            if (settled)
                return;
            settled = true;
            reject(error);
        };
        const request = requester(input, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(body, 'utf8')),
                ...headers,
            },
            signal,
        }, response => {
            const chunks = [];
            let totalBytes = 0;
            response.on('data', chunk => {
                const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                totalBytes += buffer.byteLength;
                if (totalBytes > MAX_POST_RESPONSE_BYTES) {
                    fail(new Error('RESPONSE_TOO_LARGE'));
                    return;
                }
                chunks.push(buffer);
            });
            response.on('error', fail);
            response.on('end', () => {
                if (settled)
                    return;
                settled = true;
                const text = Buffer.concat(chunks).toString('utf8');
                resolve({
                    ok: response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300,
                    statusCode: response.statusCode,
                    async json() { return JSON.parse(text); },
                });
            });
        });
        request.once('error', fail);
        request.write(body);
        request.end();
    });
}
