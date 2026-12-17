import type { ImageKind } from "./token.ts";

export type ImageSource = "stored" | "thumb" | "display";

export function imageSources(
	kind: ImageKind,
	hasStored: boolean,
	transformable: boolean
): ImageSource[] {
	const stored: ImageSource[] = hasStored ? ["stored"] : [];
	if (kind === "s") return transformable ? [...stored, "thumb"] : stored;
	if (!transformable) return [];
	return [kind === "d" ? "display" : "thumb", ...stored];
}
