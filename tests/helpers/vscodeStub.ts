/** Stands in for the module the editor provides. Tests fill in what they need. */
export const lm: { selectChatModels?: () => Promise<unknown[]> } = {};
export const LanguageModelChatMessage = { User: (text: string) => ({ text }) };
export class CancellationTokenSource {
  token = {};
  cancel(): void {}
  dispose(): void {}
}
export const Uri = {
  joinPath: (base: unknown, ...parts: string[]) => [String(base), ...parts].join('/'),
};
export const settings: Record<string, unknown> = {};
export const workspace = {
  getConfiguration: (section: string) => ({
    get: (key: string, fallback: unknown) => settings[`${section}.${key}`] ?? fallback,
  }),
};
