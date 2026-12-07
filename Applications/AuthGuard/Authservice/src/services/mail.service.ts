import { AppError } from "../plugins/error-handler.js";
import { createHmac } from "node:crypto";

export type MailConfig =
  | { apiUrl: string; apiKey: string; from: string }
  | { admincoreUrl: string; productKey: string };
type AdmincoreMailConfig = Extract<MailConfig, { admincoreUrl: string }>;

/** Sends transactional email through the configured direct provider or Admincore gateway. */
export class MailService {
  constructor(
    private readonly config: MailConfig,
    private readonly log: (msg: string) => void = (msg) => console.error(msg),
  ) {}

  public async send(to: string, subject: string, text: string): Promise<void> {
    if ("admincoreUrl" in this.config) {
      return this.sendThroughAdmincore(this.config, to, subject, text);
    }

    let res: Response;
    try {
      res = await fetch(this.config.apiUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: this.config.from, to: [to], subject, text }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err: unknown) {
      const errorType = err instanceof Error ? err.name : "unknown";
      this.log(`[mail] Resend request failed error_type=${errorType}`);
      throw new AppError({ statusCode: 502, code: "AUTH_EMAIL_DELIVERY_FAILED", message: "Could not send email." });
    }
    if (!res.ok) {
      this.log(`[mail] Resend rejected email status=${res.status}`);
      throw new AppError({ statusCode: 502, code: "AUTH_EMAIL_DELIVERY_FAILED", message: "Could not send email." });
    }
  }

  private async sendThroughAdmincore(
    config: AdmincoreMailConfig,
    to: string,
    subject: string,
    text: string,
  ): Promise<void> {
    let res: Response;
    try {
      const payload = { product: "authguard", to: [to], subject, text_content: text };
      const idempotencyKey = createHmac("sha256", config.productKey)
        .update(JSON.stringify(payload))
        .digest("hex");
      res = await fetch(config.admincoreUrl, {
        method: "POST",
        headers: {
          "X-Product-Key": config.productKey,
          "Idempotency-Key": idempotencyKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        redirect: "error",
        signal: AbortSignal.timeout(45_000),
      });
    } catch (err: unknown) {
      const errorType = err instanceof Error ? err.name : "unknown";
      this.log(`[mail] Admincore request failed error_type=${errorType}`);
      throw new AppError({ statusCode: 502, code: "AUTH_EMAIL_DELIVERY_FAILED", message: "Could not send email." });
    }

    let result: { success?: unknown; status?: unknown } | null = null;
    if (res.ok) {
      try {
        result = await res.json() as { success?: unknown; status?: unknown };
      } catch {
        // An invalid success response may follow an accepted send; do not retry through another provider.
      }
    }
    if (!res.ok || result?.success !== true || result.status !== "sent") {
      this.log(`[mail] Admincore rejected or could not confirm email status=${res.status}`);
      throw new AppError({ statusCode: 502, code: "AUTH_EMAIL_DELIVERY_FAILED", message: "Could not send email." });
    }
  }

  public sendOtp(to: string, otp: string, purpose: "signup" | "reset", ttlSeconds: number): Promise<void> {
    const minutes = Math.ceil(ttlSeconds / 60);
    const action = purpose === "signup" ? "verify your email" : "reset your password";
    return this.send(
      to,
      "Your Zolexora verification code",
      `Use ${otp} to ${action}. The code expires in ${minutes} minutes. If you did not request it, ignore this email.`,
    );
  }
}
