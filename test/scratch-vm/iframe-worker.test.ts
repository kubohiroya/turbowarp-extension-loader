// @ts-nocheck -- a hand-built page around the VM's own iframe worker messages
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canTerminate, guardIframeMessages, terminateWorker} from '../../dist/scratch-vm/iframe-worker.js';

test('only the iframe a message names can send it, and an ended worker hears nothing more', t => {
    const globals = {window: globalThis.window, document: globalThis.document};
    t.after(() => Object.assign(globalThis, globals));
    const revoked = [];
    t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
    const frames = [];
    globalThis.window = new EventTarget();
    globalThis.document = {querySelectorAll: () => frames};
    const heard = [];
    const createWorker = id => {
        const iframe = {dataset: {id}, contentWindow: {}, src: `blob:${id}`, remove () {
            frames.splice(frames.indexOf(this), 1);
            this.contentWindow = null;
        }};
        frames.push(iframe);
        const worker = {iframe, queuedMessages: ['waiting'], onmessage: event => heard.push([id, event.data])};
        // The VM listens this way: by the ID alone, for as long as the page lives.
        window.addEventListener('message', event => {
            if (event.data?.vmIframeId === id) worker.onmessage({data: event.data.message});
        });
        return worker;
    };
    const send = (source, data) => window.dispatchEvent(Object.assign(new Event('message'), {source, data}));
    guardIframeMessages();
    guardIframeMessages();
    const first = createWorker('first');
    const second = createWorker('second');
    const source = first.iframe.contentWindow;

    send(source, {vmIframeId: 'first', message: 1});
    send(source, {vmIframeId: 'second', message: 'forged'});
    send({}, {vmIframeId: 'first', message: 'forged'});
    send(second.iframe.contentWindow, {vmIframeId: 'second', message: 2});
    assert.deepEqual(heard, [['first', 1], ['second', 2]]);

    let other = 0;
    window.addEventListener('message', () => other++);
    send({}, 'unrelated');
    send({}, {type: 'unrelated'});
    assert.equal(other, 2);

    assert.equal(canTerminate(first), true);
    terminateWorker(first);
    send(source, {vmIframeId: 'first', message: 'late'});
    assert.equal(heard.length, 2);
    assert.deepEqual(revoked, ['blob:first']);
    assert.deepEqual(first.queuedMessages, []);
    assert.deepEqual(frames, [second.iframe]);
});

test('a worker that can end itself does so', () => {
    let ended = 0;
    const worker = {terminate: () => ended++};
    assert.equal(canTerminate(worker), true);
    terminateWorker(worker);
    assert.equal(ended, 1);
    assert.equal(canTerminate({}), false);
});
