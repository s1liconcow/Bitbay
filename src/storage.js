import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export async function fileStorage(directory) {
  const defaultDir = ".bitbay/data";
  const previousDir = ".sites-runtime/data";
  const root = resolve(directory ??
    (!existsSync(defaultDir) && existsSync(previousDir) ? previousDir : defaultDir));
  await mkdir(root, { recursive: true });
  const locks = new Map();
  const fileFor = (key) => resolve(root, createHash("sha256").update(key).digest("hex") + ".json");

  async function read(key) {
    try {
      return JSON.parse(await readFile(fileFor(key), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  return {
    async get(key) {
      const stored = await read(key);
      if (!stored) return null;
      return {
        body: Buffer.from(stored.value, "base64"),
        etag: stored.etag,
        contentType: stored.contentType ?? stored.httpMetadata?.contentType,
        filename: stored.filename ?? stored.customMetadata?.name,
      };
    },
    async put(key, value, { ifMatch, ifNoneMatch, contentType, filename }) {
      const previous = locks.get(key) ?? Promise.resolve();
      const write = previous.catch(() => {}).then(async () => {
        const old = await read(key);
        if ((ifNoneMatch === "*" && old) || (ifMatch && old?.etag !== ifMatch))
          return null;
        const bytes = Buffer.from(value);
        const etag = createHash("sha256").update(bytes).digest("hex");
        const file = fileFor(key);
        await writeFile(file + ".tmp", JSON.stringify({
          value: bytes.toString("base64"),
          etag,
          contentType,
          filename,
        }));
        await rename(file + ".tmp", file);
        return { etag };
      });
      locks.set(key, write);
      try {
        return await write;
      } finally {
        if (locks.get(key) === write) locks.delete(key);
      }
    },
  };
}

export function s3Storage({ bucket, region, endpoint, pathStyle, prefix = "" }) {
  if (!bucket || !region)
    throw new Error("Set BITBAY_S3_BUCKET and AWS_REGION for object storage.");
  if (pathStyle && !["true", "false"].includes(pathStyle))
    throw new Error("BITBAY_S3_PATH_STYLE must be true or false.");
  const client = new S3Client({
    region,
    endpoint,
    forcePathStyle: pathStyle ? pathStyle === "true" : Boolean(endpoint),
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { requestTimeout: 10000, throwOnRequestTimeout: true },
  });
  const namespace = prefix.replace(/^\/+|\/+$/g, "");
  const location = (key) => ({
    Bucket: bucket,
    Key: namespace ? namespace + "/" + key : key,
  });

  return {
    async get(key) {
      let object;
      try {
        object = await client.send(new GetObjectCommand(location(key)));
      } catch (error) {
        if (["NoSuchKey", "NotFound"].includes(error.name)) return null;
        throw error;
      }
      if (!object.ETag) {
        object.Body?.destroy();
        throw new Error("Object storage returned an object without an ETag.");
      }
      const encoded = object.Metadata?.["bitbay-filename"];
      let filename = object.Metadata?.name;
      if (encoded) {
        try {
          filename = decodeURIComponent(encoded);
        } catch {}
      }
      return {
        body: object.Body.transformToWebStream(),
        etag: object.ETag,
        contentType: object.ContentType,
        filename,
      };
    },
    async put(key, value, { ifMatch, ifNoneMatch, contentType, filename }) {
      let written;
      try {
        written = await client.send(new PutObjectCommand({
          ...location(key),
          Body: Buffer.from(value),
          IfMatch: ifMatch,
          IfNoneMatch: ifNoneMatch,
          ContentType: contentType,
          Metadata: filename ? { "bitbay-filename": encodeURIComponent(filename) } : undefined,
        }));
      } catch (error) {
        if ([409, 412].includes(error.$metadata?.httpStatusCode)) return null;
        throw error;
      }
      if (!written.ETag)
        throw new Error("Object storage accepted a write without returning an ETag.");
      return { etag: written.ETag };
    },
  };
}
