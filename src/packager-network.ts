// SPDX-License-Identifier: MPL-2.0
/**
 * The addresses packaged output may reach. The author names each one, the person who opens the
 * output is told, and a Content-Security-Policy keeps everything else out.
 */

/**
 * The origins in text that names one per line. A name without a scheme means `https:`. Throws
 * `INVALID_NETWORK_ADDRESS`, with the `address`, for anything but one encrypted origin: a wildcard, a
 * path or `http:` would allow more, or something else, than the list says.
 */
export function parseNetworkAddresses(text: string): string[] {
    const origins = text.split(/\s+/).filter(Boolean).map(address => {
        let url: URL | undefined;
        try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`); } catch { /* refused below */ }
        if (!url || address.endsWith(':') || !['https:', 'wss:'].includes(url.protocol) || !/^[a-z0-9.-]+$/.test(url.hostname) ||
            url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
            throw Object.assign(new Error(`Name one https: or wss: address without a path or a wildcard: ${address}`),
                {code: 'INVALID_NETWORK_ADDRESS', address});
        }
        return `${url.protocol}//${url.host}`;
    });
    return [...new Set(origins)];
}

/** What a document may load. No address ever allows code: extensions are pinned in the project. */
export const networkPolicy = (sources: readonly string[]) => {
    const extra = sources.map(source => ` ${source}`).join('');
    return `img-src data: blob:${extra}; media-src data: blob:${extra}; font-src data: blob:${extra}; connect-src ${sources.join(' ') || "'none'"}`;
};

const embed = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * Host code that runs before the project, and so before any extension. It shows the addresses, and
 * then adds the policy that holds from there on: policies only ever narrow each other, so this also
 * closes the way to the page's own site that a ZIP needed to read its project file.
 */
export function networkScript(network: readonly string[], locale: string) {
    const ja = /^ja(?:-|$)/i.test(locale);
    const words = ja ? {
        title: 'この作品は外部と通信します',
        body: '作品が次の接続先と通信することを、作者が指定しています。許可すると、作品と拡張機能は、入力した内容などをこれらの接続先に送れます。',
        deny: '通信せずに続ける', allow: '通信を許可して続ける'
    } : {
        title: 'This project uses the network',
        body: 'Its author named the addresses below. If you allow this, the project and its extensions can send them data, such as what you type.',
        deny: 'Continue without network', allow: 'Allow and continue'
    };
    return `
    const network = ${embed(network)};
    const askNetwork = () => new Promise(resolve => {
        const words = ${embed(words)};
        const add = (parent, tag, text) => {
            const element = document.createElement(tag);
            element.textContent = text;
            parent.append(element);
            return element;
        };
        const dialog = add(document.body, 'dialog', '');
        dialog.setAttribute('data-testid', 'tw-plus-network');
        dialog.setAttribute('aria-labelledby', 'tw-plus-network-title');
        dialog.style.cssText = 'max-width:min(520px,90vw);box-sizing:border-box;padding:24px;border:0;border-radius:12px;background:#fff;color:#172033;font:16px/1.6 system-ui,sans-serif';
        const title = add(dialog, 'h2', words.title);
        title.id = 'tw-plus-network-title';
        title.style.cssText = 'margin:0;font-size:20px';
        add(dialog, 'p', words.body);
        const list = add(dialog, 'ul', '');
        for (const address of network) add(list, 'li', address).style.overflowWrap = 'anywhere';
        const buttons = add(dialog, 'div', '');
        buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;justify-content:flex-end';
        for (const [name, allowed] of [['deny', false], ['allow', true]]) {
            const button = add(buttons, 'button', words[name]);
            button.type = 'button';
            button.setAttribute('data-testid', 'tw-plus-network-' + name);
            button.style.cssText = 'font:inherit;padding:8px 16px;cursor:pointer';
            button.addEventListener('click', () => {
                dialog.remove();
                resolve(allowed);
            });
        }
        // Escape is refusing.
        dialog.addEventListener('cancel', () => {
            dialog.remove();
            resolve(false);
        });
        dialog.showModal();
    });
    const load = vm.loadProject;
    vm.loadProject = async function(...args) {
        const allowed = network.length > 0 && await askNetwork();
        const policy = document.createElement('meta');
        policy.httpEquiv = 'Content-Security-Policy';
        policy.content = allowed ? ${embed(networkPolicy(network))} : ${embed(networkPolicy([]))};
        document.head.append(policy);
        return load.apply(this, args);
    };`;
}
