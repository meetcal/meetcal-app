import type { OxlintOverride } from 'oxlint';

export declare const meta: { name: 'meetcal-comments' };
export declare const rules: Record<string, unknown>;

type JavaScriptComment = { type: 'Line' | 'Block' | 'Shebang'; value: string };

export declare const commentPolicyExemptPaths: readonly string[];
export declare const isExemptFromCommentPolicy: (path: string) => boolean;
export declare const oxlintLintedPaths: readonly string[];
export declare const isLintedByOxlint: (path: string) => boolean;
export declare const isAllowedJavaScriptComment: (comment: JavaScriptComment) => boolean;
export declare const noCommentsOverride: () => OxlintOverride;
