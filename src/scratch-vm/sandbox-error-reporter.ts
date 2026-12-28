// SPDX-License-Identifier: MPL-2.0

/**
 * Runs in the sandbox before the extension under development, and sends the stack of each call that
 * fails just before the VM sends the error itself. It is text because a bundler may rewrite a
 * function to use helpers that the sandbox does not have.
 */
const REPORTER = `(() => {
    const report = error => {
        try {
            parent.postMessage({vmIframeId: __WRAPPED_IFRAME_ID__, message: {failedCallStack: String(error?.stack)}}, '*');
        } catch {
            // The stack of what was thrown cannot be read.
        }
    };
    const register = Scratch.extensions.register;
    // Only calls from outside pass through here. The extension's calls to itself use its own object.
    Scratch.extensions.register = extension => register(new Proxy({}, {
        get: (_, name) => {
            const method = extension[name];
            if (typeof method !== 'function') return method;
            return (...args) => {
                try {
                    const result = Promise.resolve(method.apply(extension, args));
                    result.catch(report);
                    return result;
                } catch (error) {
                    report(error);
                    throw error;
                }
            };
        }
    }));
})();
`;

/**
 * @param code Code of the extension under development.
 * @param source Name its frames get in a stack.
 * @returns A script that runs the code and reports the stacks of the calls that fail.
 */
export const withErrorReporter = (code: string, source: string) =>
    // The code stays a script of its own, so that its lines, columns and directives do not change.
    `${REPORTER}(0, eval)(${JSON.stringify(`${code}\n//# sourceURL=${source}\n`)});`;
