import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { dispatchRpcRequest, type RpcHostAdapters } from '../../src/extension/panel/rpcDispatcher';
import type { RpcResponseEnvelope, WebviewRequest } from '../../src/shared/protocol';
import { closeRealStore } from './realStore';

export function removeTempDir(dir: string): Promise<void> {
  return fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

type WithoutRoot<T> = T extends { repoRoot: string } ? Omit<T, 'repoRoot'> : never;

export class TestRepo {
  private static created: string[] = [];

  private constructor(readonly dir: string) {}

  static async create(...initArgs: string[]): Promise<TestRepo> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-feat-')));
    TestRepo.created.push(dir);
    const repo = new TestRepo(dir);
    repo.git('init', '-q', '-b', 'main', ...initArgs);
    repo.configure();
    return repo;
  }

  static async cloneOf(origin: TestRepo): Promise<TestRepo> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-clone-')));
    TestRepo.created.push(dir);
    execFileSync('git', ['clone', '-q', origin.dir, dir], { stdio: 'pipe' });
    const repo = new TestRepo(dir);
    repo.configure();
    return repo;
  }

  static async cleanup(): Promise<void> {
    await closeRealStore();
    await Promise.all(TestRepo.created.splice(0).map(removeTempDir));
  }

  private configure(): void {
    this.git('config', 'user.name', 'Test User');
    this.git('config', 'user.email', 'test@example.com');
    this.git('config', 'core.autocrlf', 'false');
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.dir, stdio: 'pipe' }).toString();
  }

  async write(rel: string, content: string | Buffer): Promise<void> {
    await fs.mkdir(path.dirname(path.join(this.dir, rel)), { recursive: true });
    await fs.writeFile(path.join(this.dir, rel), content);
  }

  read(rel: string): Promise<string> {
    return fs.readFile(path.join(this.dir, rel), 'utf8');
  }

  exists(rel: string): Promise<boolean> {
    return fs.lstat(path.join(this.dir, rel)).then(
      () => true,
      () => false,
    );
  }

  commitAll(message: string): string {
    this.git('add', '-A');
    this.git('commit', '-qm', message);
    return this.head();
  }

  head(rev = 'HEAD'): string {
    return this.git('rev-parse', rev).trim();
  }

  status(): string {
    return this.git('status', '--short');
  }

  subjects(rev = 'HEAD'): string[] {
    return this.git('log', '--format=%s', rev).trim().split('\n');
  }

  /** Sends a request through the real RPC dispatcher, like the webview does. */
  async send(request: WithoutRoot<WebviewRequest>): Promise<RpcResponseEnvelope> {
    return dispatchRpcRequest(
      { id: '1', request: { ...request, repoRoot: this.dir } as WebviewRequest },
      {} as RpcHostAdapters,
    );
  }

  /** Same as send, but unwraps the data and throws on failure. */
  async call<T = unknown>(request: WithoutRoot<WebviewRequest>): Promise<T> {
    const res = await this.send(request);
    if (!res.ok) {
      throw Object.assign(new Error(res.error.message), { code: res.error.code });
    }
    return res.data as T;
  }

  async snapshotIdOf(request: WithoutRoot<WebviewRequest>): Promise<string> {
    const res = await this.send(request);
    if (!res.ok || !res.snapshotId) {
      throw new Error(`No snapshot: ${JSON.stringify(res)}`);
    }
    return res.snapshotId;
  }
}
