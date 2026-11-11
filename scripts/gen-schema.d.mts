// Types for scripts/gen-schema.mjs, so tests can import the generator.
export declare const UPSTREAM_VERSION: string;
export declare const UPSTREAM_FILE: string;
export declare const OUTPUT_FILE: string;
export declare function upstreamSettingPaths(schema: object): string[];
export declare function buildSchema(options?: { upstream?: object }): Promise<Record<string, unknown>>;
export declare function serialize(schema: object): string;
