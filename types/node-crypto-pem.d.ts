import "node:crypto";
declare module "node:crypto" {
  interface KeyObject {
    export(options: {
      type: "pkcs1" | "spki" | "pkcs8" | "sec1";
      format: "pem";
      cipher?: string;
      passphrase?: string | Buffer;
    }): string;
  }
}
