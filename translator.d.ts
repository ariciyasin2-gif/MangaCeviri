export interface Balloon { id: string; text: string }
export interface TranslationRequest { balloons: Balloon[]; glossary: Record<string,string>; previous?: {en:string; tr:string}[] }
export interface EngineIdentity { id: 'opus'|'chrome'|'ollama'|'claude'|'hybrid'; model: string; version: string }
export interface TranslationResult { translations: string[]; engine: EngineIdentity; warnings: string[]; metrics?: Record<string,number> }
/** Implementations initialize lazily and reuse their model until dispose/cancellation. */
export interface Translator {
  describe(options: unknown): Promise<EngineIdentity>;
  translate(request: TranslationRequest, options: unknown, expected?: EngineIdentity): Promise<TranslationResult>;
  /** Clears provider/model information caches and releases in-memory model state when supported. */
  clearCache?(): Promise<void>;
  dispose(): Promise<void>;
}
