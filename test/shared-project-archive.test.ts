import assert from 'node:assert/strict';
import {test} from 'node:test';
import JSZip from '@turbowarp/jszip';
import {
    beginProjectArchiveRead, createSharedProjectParser, editorProjectArchives, readPreparedVMProject, reviewedProjectArchive
} from '@kubohiroya/turbowarp-extension-loader/shared-project-archive';

test('concurrent archive reads keep review and VM data separate and discard rejected reads', async () => {
    const vm = {};
    const input = Uint8Array.of(0x50, 0x4b);
    const first = beginProjectArchiveRead(vm, input)!;
    const second = beginProjectArchiveRead(vm, input)!;
    assert.equal(first.invoke(() => editorProjectArchives.capture(vm)), first.read);
    assert.equal(second.invoke(() => editorProjectArchives.capture(vm)), second.read);
    assert.equal(editorProjectArchives.capture(vm), undefined);

    const firstArchive = {project: {targets: [{name: 'first'}]}, projectBytes: 1, openZip: () => new JSZip()};
    const secondArchive = {...firstArchive, project: {targets: [{name: 'second'}]}};
    let firstInput: unknown, secondInput: unknown;
    await Promise.all([
        assert.rejects(editorProjectArchives.load(input, firstArchive, async bytes => {
            firstInput = bytes;
            await Promise.resolve();
            assert.equal(reviewedProjectArchive(bytes), firstArchive);
            const project = readPreparedVMProject(bytes)!.project as typeof firstArchive.project;
            project.targets[0]!.name = 'mutated';
            assert.equal(firstArchive.project.targets[0]!.name, 'first');
            throw Error('Rejected project');
        }), /Rejected project/),
        editorProjectArchives.load(input, secondArchive, async bytes => {
            secondInput = bytes;
            assert.notEqual(bytes, firstInput);
            assert.equal(reviewedProjectArchive(bytes), secondArchive);
        })
    ]);
    assert.equal(reviewedProjectArchive(firstInput), undefined);
    assert.equal(reviewedProjectArchive(secondInput), undefined);
    assert.equal(reviewedProjectArchive(input), undefined);
});

test('the VM parser reuses a verified read and leaves everything else to the parser it wraps', async () => {
    const calls: unknown[][] = [];
    const parser = createSharedProjectParser((input, isSprite, callback) => {
        calls.push(['parse', input, isSprite]);
        if (input === 'broken') callback(Error('Invalid project'));
        else callback(null, [{parsed: input}, 'own zip']);
    }, (isSprite, project, callback) => {
        calls.push(['validate', project, isSprite]);
        callback(null, project);
    });
    const run = (input: unknown, isSprite = false) => new Promise<[unknown, unknown]>((resolve, reject) =>
        parser(input, isSprite, (error, result) => error ? reject(error) : resolve(result!)));
    const input = Uint8Array.of(0x50, 0x4b);
    const zip = new JSZip();
    const archive = {project: {targets: []}, projectBytes: 1, openZip: () => zip};

    await editorProjectArchives.load(input, archive, async view => {
        const [project, shared] = await run(view);
        assert.deepEqual(project, archive.project);
        assert.notEqual(project, archive.project);
        assert.equal(shared, zip);
        assert.deepEqual(calls.splice(0), [['validate', {targets: []}, false]]);
        assert.deepEqual(await run(view, true), [{parsed: view}, 'own zip']);
    });
    await editorProjectArchives.load(input, {...archive, parserText: '{}'}, async view =>
        assert.deepEqual(await run(view), [{parsed: '{}'}, zip]));
    await editorProjectArchives.load(input, {...archive, parserText: 'broken'}, async view =>
        assert.rejects(run(view), /Invalid project/));
    assert.deepEqual(await run(input), [{parsed: input}, 'own zip']);
});
