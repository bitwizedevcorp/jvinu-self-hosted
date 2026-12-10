/**
 * Endpoints may point anywhere a person can reach — localhost emulators, a NAS on the LAN —
 * but never at a cloud metadata service, however the address is written or resolved.
 */
import dns from "node:dns";
import { createServer, type AddressInfo } from "node:net";
import net from "node:net";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { forbiddenAddress, forbiddenHost, guardLookups } from "../app/lib/server/egress";
import { cleanEndpoint } from "../app/lib/server/http";

describe("egress", () => {
  it("knows metadata addresses in every form", () => {
    for (const address of ["169.254.169.254", "169.254.170.2", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "fe80::1", "fd00:ec2::254", "100.100.100.200"]) {
      expect(forbiddenAddress(address), address).toBe(true);
    }
    for (const address of ["127.0.0.1", "::1", "10.0.0.5", "172.17.0.2", "192.168.1.10", "8.8.8.8", "2606:4700::1111", "not an address"]) {
      expect(forbiddenAddress(address), address).toBe(false);
    }
  });

  it("refuses metadata names and addresses as endpoints, and keeps everything else", () => {
    for (const host of ["metadata.google.internal", "METADATA.google.internal.", "metadata", "[::ffff:a9fe:a9fe]", "169.254.169.254"]) {
      expect(forbiddenHost(host), host).toBe(true);
    }
    for (const host of ["localhost", "floci", "host.docker.internal", "minio.lan", "s3.eu-west-1.amazonaws.com"]) {
      expect(forbiddenHost(host), host).toBe(false);
    }
    // The URL parser turns decimal, hex and octal spellings into the dotted address first.
    for (const endpoint of ["http://169.254.169.254", "http://2852039166/", "http://0xa9fea9fe", "http://0251.0376.0251.0376", "http://[::ffff:169.254.169.254]:4566", "http://metadata.google.internal"]) {
      expect(cleanEndpoint(endpoint), endpoint).toBeNull();
    }
    expect(cleanEndpoint("http://localhost:4566")).toBe("http://localhost:4566");
    expect(cleanEndpoint("http://minio:9000/")).toBe("http://minio:9000");
  });

  it("refuses names that resolve to a metadata address, as connections are made", async () => {
    guardLookups();
    guardLookups(); // once is enough; a second call changes nothing
    // An IP literal resolves to itself, offline: the same path a rebinding name would take.
    await expect(promisify(dns.lookup)("169.254.169.254")).rejects.toMatchObject({ code: "EJVINUBLOCKED" });
    await expect(dns.promises.lookup("169.254.169.254")).rejects.toMatchObject({ code: "EJVINUBLOCKED" });
    await expect(dns.promises.lookup("169.254.169.254", { all: true })).rejects.toMatchObject({ code: "EJVINUBLOCKED" });
    const blocked = await new Promise<NodeJS.ErrnoException | null>((resolve) => dns.lookup("169.254.169.254", { all: true }, (error) => resolve(error)));
    expect(blocked?.code).toBe("EJVINUBLOCKED");
    await expect(promisify(dns.lookup)("127.0.0.1")).resolves.toMatchObject({ address: "127.0.0.1" });
    await expect(dns.promises.lookup("localhost")).resolves.toBeTruthy();
  });

  it("refuses to connect to a metadata address written as an IP, which skips any lookup", async () => {
    guardLookups();
    // What a redirect to http://169.254.169.254/ would make an SDK do. Refused before any
    // packet leaves: a short timeout stands in for "it tried".
    const attempt = (options: net.NetConnectOpts) =>
      new Promise<string>((resolve) => {
        const socket = net.connect(options);
        socket.setTimeout(1500, () => {
          socket.destroy();
          resolve("tried to connect");
        });
        socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
        socket.on("connect", () => {
          socket.destroy();
          resolve("connected");
        });
      });
    expect(await attempt({ host: "169.254.169.254", port: 80 })).toBe("EJVINUBLOCKED");
    expect(await attempt({ host: "fd00:ec2::254", port: 80 })).toBe("EJVINUBLOCKED");
    await expect(fetch("http://169.254.169.254/latest/meta-data/", { signal: AbortSignal.timeout(1500) })).rejects.toMatchObject({
      cause: { code: "EJVINUBLOCKED" },
    });

    // Everything else still connects.
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    expect(await attempt({ host: "127.0.0.1", port: (server.address() as AddressInfo).port })).toBe("connected");
    server.close();
  });
});
