// SPDX-License-Identifier: MPL-2.0
import type {ScratchVM} from './vm.js';

/**
 * The VM runs a sandboxed extension in an iframe, tells the messages of these iframes apart by an ID
 * in the message alone, and never removes one. This adds, from outside, what a host needs on top.
 */

let guarded = false;

/**
 * Drop messages that carry the ID of an extension iframe but do not come from it. Call this before
 * the VM makes an iframe: Chromium calls the listeners of a window in the order they were added.
 */
export const guardIframeMessages = () => {
    if (guarded || typeof window === 'undefined') return;
    guarded = true;
    window.addEventListener('message', event => {
        const id = event.data?.vmIframeId;
        if (typeof id === 'undefined') return;
        for (const iframe of document.querySelectorAll<HTMLIFrameElement>('iframe.tw-custom-extension-frame')) {
            if (iframe.dataset.id === id && iframe.contentWindow === event.source) return;
        }
        event.stopImmediatePropagation();
    }, true);
};

export const canTerminate = (worker: ScratchVM) => typeof worker.terminate === 'function' || Boolean(worker.iframe);

/** End a worker of the VM. The guard drops anything an iframe sent before it was removed. */
export const terminateWorker = (worker: ScratchVM) => {
    if (typeof worker.terminate === 'function') {
        worker.terminate();
        return;
    }
    worker.iframe.remove();
    URL.revokeObjectURL(worker.iframe.src);
    worker.queuedMessages.length = 0;
    worker.onmessage = () => {};
};
