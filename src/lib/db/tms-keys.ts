import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { hashApiKey } from "@/lib/tms/client";

function getEncryptionKey(overrideBase64?: string): Buffer {
  const raw = (overrideBase64 ?? process.env.ENCRYPTION_KEY)?.trim();
  if (!raw) {
    throw new Error("Missing ENCRYPTION_KEY environment variable");
  }
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) {
    throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  }
  return buf;
}

export function encryptTmsKey(
  plainKey: string,
  encryptionKeyBase64?: string,
): string {
  const key = getEncryptionKey(encryptionKeyBase64);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plainKey, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptTmsKey(
  payload: string,
  encryptionKeyBase64?: string,
): string {
  const key = getEncryptionKey(encryptionKeyBase64);
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted TMS key format");
  }
  const iv = Buffer.from(parts[0], "base64");
  const tag = Buffer.from(parts[1], "base64");
  const data = Buffer.from(parts[2], "base64");

  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}

export async function upsertEncryptedTmsKey(
  prisma: PrismaClient,
  plainKey: string,
): Promise<{ id: string; keyHash: string }> {
  const keyHash = hashApiKey(plainKey);
  const encryptedKey = encryptTmsKey(plainKey);
  const record = await prisma.tmsKey.upsert({
    where: { keyHash },
    create: { keyHash, encryptedKey },
    update: { encryptedKey },
    select: { id: true, keyHash: true },
  });
  return record;
}

export async function resolveTmsKeyForShipment(
  prisma: PrismaClient,
  tmsKeyRef: string | null | undefined,
): Promise<string> {
  if (tmsKeyRef) {
    const record = await prisma.tmsKey.findFirst({
      where: { OR: [{ id: tmsKeyRef }, { keyHash: tmsKeyRef }] },
      select: { encryptedKey: true },
    });
    if (record) {
      return decryptTmsKey(record.encryptedKey);
    }
  }
  const fallback = process.env.TMS_API_KEY?.trim();
  if (!fallback) {
    throw new Error("Missing TMS_API_KEY");
  }
  return fallback;
}
