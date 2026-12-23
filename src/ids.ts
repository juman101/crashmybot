import { createHash, randomBytes, randomInt } from "node:crypto";

export const newId = () => randomBytes(9).toString("base64url");
export const newToken = () => randomBytes(24).toString("base64url");
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const newCode = () => String(randomInt(0, 10_000)).padStart(4, "0");
