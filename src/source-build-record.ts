import {LoaderError, type ExtensionSpec} from './index.js';

export interface SourceBuildReceipt {
    readonly formatVersion: 1;
    readonly profile: 'turbowarp-typescript-v1';
    readonly execution: 'sandboxed';
    readonly compiler: Readonly<{name: 'rolldown'; version: string; integrity: string}>;
    readonly snapshotSHA256: string;
    readonly lockfileSHA256: string;
    readonly outputs: Readonly<Record<string, string>>;
    readonly source: Readonly<{kind: 'local-snapshot'} | {kind: 'github'; repository: string; commit: string}>;
}
export interface SourceBuildRecord {
    readonly formatVersion: 1;
    readonly receipt: SourceBuildReceipt;
    readonly artifacts: readonly Readonly<{file: string; path: string; sha256: string}>[];
}
export interface SourceBuildAddition {
    readonly receipt: SourceBuildReceipt;
    readonly files: readonly (readonly [string, Uint8Array])[];
}
const SHA = /^[a-f0-9]{64}$/;
const FILE = /^[a-z0-9][a-z0-9._-]{0,119}$/i;
const MAX_FILE = 4 * 1024 * 1024;
function invalid(message: string): never { throw new LoaderError('INVALID_BUILD_RECORD', message); }
const plainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' &&
    !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
function keys(value: unknown, allowed: readonly string[]): asserts value is Record<string, unknown> {
    if (!plainObject(value) ||
        Object.keys(value).some(key => !allowed.includes(key))) invalid('Invalid source build record fields');
}
const hash = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))),
    byte => byte.toString(16).padStart(2, '0')).join('');

function receiptOf(value: unknown): SourceBuildReceipt {
    keys(value, ['formatVersion', 'profile', 'execution', 'compiler', 'snapshotSHA256', 'lockfileSHA256', 'outputs', 'source']);
    if (value.formatVersion !== 1 || value.profile !== 'turbowarp-typescript-v1' || value.execution !== 'sandboxed' ||
        typeof value.snapshotSHA256 !== 'string' || !SHA.test(value.snapshotSHA256) ||
        typeof value.lockfileSHA256 !== 'string' || !SHA.test(value.lockfileSHA256)) invalid('Unsupported or invalid source receipt');
    keys(value.compiler, ['name', 'version', 'integrity']);
    if (value.compiler.name !== 'rolldown' || typeof value.compiler.version !== 'string' || value.compiler.version.length > 64 ||
        !/^\d+\.\d+\.\d+$/.test(value.compiler.version) || typeof value.compiler.integrity !== 'string' ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(value.compiler.integrity)) invalid('Invalid source compiler identity');
    keys(value.source, ['kind', 'repository', 'commit']);
    let source: SourceBuildReceipt['source'];
    if (value.source.kind === 'github') {
        if (typeof value.source.repository !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value.source.repository) ||
            typeof value.source.commit !== 'string' || !/^[a-f0-9]{40}$/.test(value.source.commit)) invalid('Invalid immutable source identity');
        source = Object.freeze({kind: 'github', repository: value.source.repository, commit: value.source.commit});
    } else {
        if (value.source.kind !== 'local-snapshot' || Object.keys(value.source).length !== 1) invalid('Invalid local source identity');
        source = Object.freeze({kind: 'local-snapshot'});
    }
    if (!plainObject(value.outputs) || Object.keys(value.outputs).length !== 4) invalid('Invalid source output lock');
    const outputs = Object.entries(value.outputs);
    if (outputs.some(([file, sha]) => !FILE.test(file) || typeof sha !== 'string' || !SHA.test(sha))) {
        invalid('Invalid source output lock');
    }
    return Object.freeze({formatVersion: 1, profile: 'turbowarp-typescript-v1', execution: 'sandboxed',
        compiler: Object.freeze({name: 'rolldown' as const, version: value.compiler.version, integrity: value.compiler.integrity}),
        snapshotSHA256: value.snapshotSHA256, lockfileSHA256: value.lockfileSHA256,
        source, outputs: Object.freeze(Object.fromEntries(outputs) as Record<string, string>)});
}

/** Copy inputs before the authoring transaction yields; no caller-owned bytes enter the project. */
export function copySourceBuildAddition(value: unknown): SourceBuildAddition {
    keys(value, ['receipt', 'files']);
    const receipt = receiptOf(value.receipt);
    if (!Array.isArray(value.files) || value.files.length !== 4) invalid('A source build needs exactly four files');
    const seen = new Set<string>();
    const files = value.files.map((entry: unknown): readonly [string, Uint8Array] => {
        if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !FILE.test(entry[0]) || seen.has(entry[0]) ||
            !(entry[1] instanceof Uint8Array) || !entry[1].length || entry[1].length > MAX_FILE) invalid('Invalid source artifact bytes');
        seen.add(entry[0]);
        return Object.freeze([entry[0], new Uint8Array(entry[1])] as const);
    });
    return Object.freeze({receipt, files: Object.freeze(files)});
}

type BuildIdentity = Pick<ExtensionSpec, 'id' | 'source' | 'execution' | 'sha256'>;
/** Receipt statements are provenance, never an execution approval. */
export function validateSourceBuildRecord(value: unknown, spec: BuildIdentity): SourceBuildRecord {
    keys(value, ['formatVersion', 'receipt', 'artifacts']);
    if (value.formatVersion !== 1 || spec.execution !== 'sandboxed' || spec.source.type !== 'embedded-file') {
        invalid('Source build records require embedded sandboxed code');
    }
    const receipt = receiptOf(value.receipt);
    if (receipt.source.kind === 'github' ?
        spec.source.url !== `https://github.com/${receipt.source.repository}/tree/${receipt.source.commit}` : spec.source.url !== undefined) {
        invalid('Source build origin differs from embedded code origin');
    }
    if (!Array.isArray(value.artifacts) || value.artifacts.length !== 4) invalid('Invalid source artifact list');
    const files = new Set<string>(), paths = new Set<string>();
    const artifacts = value.artifacts.map((entry: unknown) => {
        keys(entry, ['file', 'path', 'sha256']);
        if (typeof entry.file !== 'string' || !FILE.test(entry.file) || files.has(entry.file) || typeof entry.path !== 'string' ||
            paths.has(entry.path) || typeof entry.sha256 !== 'string' || !SHA.test(entry.sha256) || receipt.outputs[entry.file] !== entry.sha256) {
            invalid('Source artifact lock differs from receipt');
        }
        files.add(entry.file); paths.add(entry.path);
        return Object.freeze({file: entry.file, path: entry.path, sha256: entry.sha256});
    });
    const bundles = artifacts.filter(entry => entry.file.endsWith('.js'));
    if (bundles.length !== 1) invalid('A source build needs one JavaScript bundle');
    const bundle = bundles[0]!;
    if (bundle.path !== spec.source.path || bundle.sha256 !== spec.sha256 ||
        !files.has(bundle.file + '.map') || !files.has('extension-manifest.json') || !files.has('extension-development.json') ||
        artifacts.some(entry => entry !== bundle && entry.path !== `extensions/${spec.id}.build/${entry.file}`)) {
        invalid('Source build references do not match the extension');
    }
    return Object.freeze({formatVersion: 1, receipt, artifacts: Object.freeze(artifacts)});
}

export async function verifySourceBuildArtifacts(spec: ExtensionSpec, read: (path: string) => Promise<Uint8Array>, signal?: AbortSignal): Promise<void> {
    if (!spec.build) return;
    const artifacts = new Map<string, Uint8Array>();
    for (const entry of spec.build.artifacts) {
        signal?.throwIfAborted();
        const bytes = await read(entry.path);
        if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_FILE || await hash(bytes) !== entry.sha256) {
            invalid('Source artifact is missing, oversized, or changed');
        }
        artifacts.set(entry.file, bytes);
    }
    signal?.throwIfAborted();
    const json = (name: string): Record<string, unknown> => {
        try {
            const value: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(artifacts.get(name)));
            if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('Invalid source artifact JSON');
            return value as Record<string, unknown>;
        } catch { return invalid('Invalid source artifact JSON'); }
    };
    const markerBytes = artifacts.get('extension-development.json')!;
    if (markerBytes.length > 8192) invalid('Source artifact marker is oversized');
    const marker = json('extension-development.json');
    const bundle = spec.build.artifacts.find(entry => entry.file.endsWith('.js'))!;
    for (const [role, file] of [['bundle', bundle.file], ['api', 'extension-manifest.json'], ['sourceMap', bundle.file + '.map']]) {
        const ref = marker[role!] as Record<string, unknown> | undefined;
        if (ref?.file !== file || ref.sha256 !== spec.build.receipt.outputs[file!]) invalid('Source marker lock differs from artifacts');
    }
    const api = json('extension-manifest.json'), map = json(bundle.file + '.map');
    if (marker.formatVersion !== 1 || marker.id !== spec.id || api.formatVersion !== 1 || api.id !== spec.id ||
        !Array.isArray(api.blocks) || !Array.isArray(api.menus) || map.version !== 3 || !Array.isArray(map.sources) ||
        map.sources.length > 128 || (map.sourceRoot !== undefined && map.sourceRoot !== '') || map.sources.some(value =>
            value !== '[external]' && (typeof value !== 'string' || value.length > 512 || !value.startsWith('src/') || /[\\:\u0000-\u001f]/.test(value) ||
            value.split('/').some(part => !part || part === '.' || part === '..')))) invalid('Invalid source artifact identities');
}

export async function prepareSourceBuildRecord(addition: SourceBuildAddition, spec: ExtensionSpec) {
    if (spec.source.type !== 'embedded-file') return invalid('Only embedded additions can carry a source build');
    const artifacts = addition.files.map(([file]) => ({file, path: file.endsWith('.js') ? spec.source.type === 'embedded-file' ?
        spec.source.path : '' : `extensions/${spec.id}.build/${file}`, sha256: addition.receipt.outputs[file]}));
    const record = validateSourceBuildRecord({formatVersion: 1, receipt: addition.receipt, artifacts}, spec);
    const files = new Map(record.artifacts.map(entry => [entry.path, addition.files.find(([file]) => file === entry.file)![1]]));
    await verifySourceBuildArtifacts({...spec, build: record}, async path => files.get(path) ?? invalid('Missing source artifact'));
    return {record, files};
}
