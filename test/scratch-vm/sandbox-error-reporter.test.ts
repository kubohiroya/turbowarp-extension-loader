// @ts-nocheck -- runs the script the sandbox gets, against hand-built stand-ins
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {withErrorReporter} from '../../dist/scratch-vm/sandbox-error-reporter.js';

const run = code => {
    const sent = [];
    let extension;
    vm.runInNewContext(withErrorReporter(code, 'development.js'), {
        __WRAPPED_IFRAME_ID__: 'frame',
        parent: {postMessage: (data, origin) => sent.push({data, origin})},
        Scratch: {extensions: {register: object => {
            extension = object;
        }}}
    });
    return {extension, sent};
};

test('a failing call reports its line and column in the code as written, and still fails the same way', async () => {
    const {extension, sent} = run(`'use strict';
class Sample {
    now () { throw new TypeError('now'); }
    async later () {
        await null;
        throw new Error('later');
    }
}
Scratch.extensions.register(new Sample());`);
    assert.throws(() => extension.now(), {name: 'TypeError', message: 'now'});
    assert.match(sent[0].data.message.failedCallStack, /^TypeError: now\n\s+at Sample\.now \(development\.js:3:20\)/);
    await assert.rejects(extension.later(), {message: 'later'});
    assert.match(sent[1].data.message.failedCallStack, /development\.js:6:15/);
    assert.equal(sent[0].data.vmIframeId, 'frame');
    assert.equal(sent.length, 2);
});

test('calls keep their object, arguments and results, and errors the extension handles are not reported', async () => {
    const {extension, sent} = run(`'use strict';
const sample = Object.freeze({
    label: 'text',
    self () { return this === sample; },
    strict () { return (function () { return this; })() === undefined; },
    fail () { throw new Error('inner'); },
    handled (value) { try { this.fail(); } catch { return value + 1; } },
    nothing () { throw null; }
});
Scratch.extensions.register(sample);`);
    assert.equal(extension.label, 'text');
    assert.equal(extension.missing, undefined);
    assert.equal(await extension.self(), true);
    assert.equal(await extension.strict(), true);
    assert.equal(await extension.handled(4), 5);
    assert.deepEqual(sent, []);
    assert.throws(() => extension.nothing(), error => error === null);
});

test('an error while the extension loads is thrown to the VM', () => {
    assert.throws(() => run('throw new Error("load");'), {message: 'load'});
    assert.throws(() => run('const = 1;'), {name: 'SyntaxError'});
});
