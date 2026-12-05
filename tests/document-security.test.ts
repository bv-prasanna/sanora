import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { assertDocumentSignature, scanDocumentWithClamAV } from "../src/security/document-scanner.js";

const pdf = Buffer.from("%PDF-1.7\nSanora security test");
const serverPort = (server: ReturnType<typeof createServer>) => (server.address() as AddressInfo).port;
const closeServer = (server: ReturnType<typeof createServer>) => new Promise<void>(resolve => server.close(() => resolve()));

async function withScanner(response: string, run: (port: number) => Promise<void>) {
  const server = createServer(socket => {
    socket.on("data", () => undefined);
    socket.on("end", () => socket.end(response));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = serverPort(server);
  try { await run(port); }
  finally { await closeServer(server); }
}

test("document signature validation rejects MIME spoofing and accepts supported file signatures", () => {
  assertDocumentSignature("application/pdf", pdf);
  assertDocumentSignature("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  assertDocumentSignature("image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assertDocumentSignature("image/webp", Buffer.from("RIFF0000WEBP"));
  assertDocumentSignature("application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  assert.throws(() => assertDocumentSignature("application/pdf", Buffer.from("<html>fake pdf</html>")), { code: "DOCUMENT_SIGNATURE_MISMATCH", status: 415 });
  assert.throws(() => assertDocumentSignature("application/unknown", Buffer.from("anything")), { code: "DOCUMENT_SIGNATURE_MISMATCH", status: 415 });
});

test("document upload is blocked when malware scanning is not configured", async () => {
  await assert.rejects(
    () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "" }),
    { code: "MALWARE_SCANNER_NOT_CONFIGURED", status: 503 }
  );
});

test("ClamAV clean verdict allows the document and infected verdict rejects it", async () => {
  await withScanner("stream: OK\0", async port => {
    await scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port });
  });
  await withScanner("stream: Eicar-Test-Signature FOUND\0", async port => {
    await assert.rejects(
      () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port }),
      { code: "MALWARE_DETECTED", status: 422 }
    );
  });
});

test("ClamAV response parser accepts a response split across TCP chunks", async () => {
  const server = createServer({ allowHalfOpen: true }, socket => {
    socket.on("data", () => undefined);
    socket.on("end", () => {
      socket.write("stream: ");
      setTimeout(() => socket.end("OK\0"), 5);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = serverPort(server);
  try {
    await scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port });
  } finally {
    await closeServer(server);
  }
});

test("ClamAV connection failures fail closed", async () => {
  const unused = createServer();
  await new Promise<void>(resolve => unused.listen(0, "127.0.0.1", resolve));
  const port = serverPort(unused);
  await closeServer(unused);
  await assert.rejects(
    () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port }),
    { code: "MALWARE_SCANNER_UNAVAILABLE", status: 503 }
  );
});

test("unexpected source stream failures fail closed", async () => {
  async function* brokenSource(): AsyncGenerator<Uint8Array> {
    yield pdf;
    throw "source stream failure";
  }
  await withScanner("stream: OK\0", async port => {
    await assert.rejects(
      () => scanDocumentWithClamAV(brokenSource(), "application/pdf", { host: "127.0.0.1", port }),
      { code: "MALWARE_SCANNER_UNAVAILABLE", status: 503 }
    );
  });
});

test("ClamAV invalid verdict responses fail closed", async () => {
  await withScanner("stream: ERROR\0", async port => {
    await assert.rejects(
      () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port }),
      { code: "MALWARE_SCANNER_INVALID_RESPONSE", status: 503 }
    );
  });
});

test("ClamAV enforces the maximum document size", async () => {
  await withScanner("stream: OK\0", async port => {
    await assert.rejects(
      () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port, maxBytes: 10 }),
      { code: "DOCUMENT_TOO_LARGE", status: 415 }
    );
  });
});

test("ClamAV streaming handles larger objects in bounded chunks", async () => {
  await withScanner("stream: OK\0", async port => {
    await scanDocumentWithClamAV((async function* () {
      yield pdf;
      yield Buffer.alloc(2 * 1024 * 1024);
    })(), "application/pdf", { host: "127.0.0.1", port });
  });
});


test("document signature checks cover legacy Word, spreadsheet and malformed WebP files", () => {
  assertDocumentSignature("application/msword", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  assertDocumentSignature("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  assert.throws(() => assertDocumentSignature("image/webp", Buffer.from("RIFF0000NOPE")), { code: "DOCUMENT_SIGNATURE_MISMATCH", status: 415 });
});

test("ClamAV settings fall back to configured environment values", async () => {
  await withScanner("stream: OK\0", async port => {
    process.env.CLAMAV_HOST = "127.0.0.1";
    process.env.CLAMAV_PORT = String(port);
    try {
      await scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf");
    } finally {
      delete process.env.CLAMAV_HOST;
      delete process.env.CLAMAV_PORT;
    }
  });
});

test("empty upload streams fail signature inspection before reaching ClamAV", async () => {
  await withScanner("stream: OK\0", async port => {
    await assert.rejects(
      () => scanDocumentWithClamAV((async function* () { })(), "application/pdf", { host: "127.0.0.1", port }),
      { code: "DOCUMENT_SIGNATURE_MISMATCH", status: 415 }
    );
  });
});


test("interrupted ClamAV connections fail closed while streaming", async () => {
  const server = createServer(socket => {
    socket.on("data", () => socket.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = serverPort(server);
  try {
    await assert.rejects(
      () => scanDocumentWithClamAV((async function* () { yield pdf; })(), "application/pdf", { host: "127.0.0.1", port }),
      { code: "MALWARE_SCANNER_UNAVAILABLE", status: 503 }
    );
  } finally {
    await closeServer(server);
  }
});
