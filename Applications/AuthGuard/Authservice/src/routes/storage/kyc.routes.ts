import { randomUUID } from "node:crypto";
import { FastifyInstance } from "fastify";
import { IAuthRepository } from "../../repositories/types.js";
import { TokenService } from "../../services/token.service.js";
import { KycStorageService } from "../../services/kyc-storage.service.js";
import { AppError } from "../../plugins/error-handler.js";
import { CONSTANTS } from "../../config/constants.js";
import { createAuthMiddleware } from "../../middleware/auth.middleware.js";
import { ADMINCORE_PERMISSION, hasAdmincorePermission, isFullPlatformAdmin } from "../../rbac/admincore-permissions.js";
import { ORG_ID_RE, USER_ID_RE, UPLOAD_BODY_LIMIT, UploadBody, parseUpload, validateUpload } from "./upload.js";
import { forbidden, isOrgAdmin } from "../auth/request.js";

const EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

interface SignedUrlBody {
  document_id?: string;
  expiry_seconds?: number;
}

export async function kycRoutes(
  app: FastifyInstance,
  opts: { kycStorage: KycStorageService; repo: IAuthRepository; tokenService: TokenService },
) {
  const authenticate = createAuthMiddleware({ tokenService: opts.tokenService, repo: opts.repo });

  app.post<{ Body: UploadBody }>(
    "/api/v1/storage/kyc/upload",
    {
      bodyLimit: UPLOAD_BODY_LIMIT,
      schema: { description: "Upload a private KYC document (PDF/PNG/JPEG/WebP, <=10MB)", tags: ["Storage"] },
    },
    async (req, reply) => {
      const u = parseUpload(req);
      validateUpload(u, CONSTANTS.STORAGE.ALLOWED_MIMES);
      await authenticate(req, reply);
      const caller = req.user!;
      if (caller.is_platform_admin && !isFullPlatformAdmin(caller)) {
        throw forbidden("Platform-wide KYC uploads are reserved for full superadmins.");
      }

      const header = (name: string) => (req.headers[name] as string | undefined)?.trim().toLowerCase();
      const headerOrg = header("x-organisation-id") || header("x-organization-id");
      const fullAdmin = isFullPlatformAdmin(caller);
      const userId = ((fullAdmin && header("x-zolexora-id")) || caller.zolexora_id || "").toLowerCase();
      const orgId = ((fullAdmin && headerOrg) || caller.org_id || headerOrg || userId).toLowerCase();

      if ((header("x-zolexora-id") && header("x-zolexora-id") !== userId) || (headerOrg && caller.org_id && headerOrg !== caller.org_id)) {
        throw forbidden("You can only upload KYC documents for your own account and organisation.");
      }
      if (!USER_ID_RE.test(userId)) {
        throw new AppError({ statusCode: 400, code: "AUTH_INVALID_ID_FORMAT", message: "Token or X-Zolexora-ID must carry a <userid>@zolexora.com handle." });
      }
      if (!ORG_ID_RE.test(orgId)) {
        throw new AppError({ statusCode: 400, code: "AUTH_INVALID_ORG_ID_FORMAT", message: "Token or X-Organisation-ID must carry a <userid>@zolexora.com handle." });
      }
      const targetAcc = await opts.repo.getAccountByZolexoraId(orgId);
      if (!targetAcc || (orgId !== userId && targetAcc.account_type !== "organisation")) {
        throw new AppError({ statusCode: 404, code: "AUTH_ORG_NOT_FOUND", message: "Account or organisation not found." });
      }

      const documentId = randomUUID();
      const key = `kyc/${orgId}/${userId}/${documentId}.${EXT[u.mime]}`;
      await opts.kycStorage.put(key, u.buffer!, u.mime);
      let doc;
      try {
        doc = await opts.repo.saveKycDocument({
          document_id: documentId,
          user_id: userId,
          owner_id: userId,
          org_id: orgId,
          document_type: req.body?.document_type,
          storage_key: key,
          file_size: u.size,
          mime_type: u.mime,
          created_at: new Date().toISOString(),
        });
      } catch (err) {
        await opts.kycStorage.remove(key);
        throw err;
      }
      return reply.status(201).send({
        document_id: doc.document_id,
        document_type: doc.document_type,
        storage_key: doc.storage_key,
        mime_type: doc.mime_type,
        file_size: doc.file_size,
        created_at: doc.created_at,
      });
    },
  );

  app.post<{ Body: SignedUrlBody }>(
    "/api/v1/storage/kyc/signed-url",
    {
      preHandler: [authenticate],
      schema: { description: "Issue a 10-15 minute signed URL (owner, org admin/owner, or platform admin)", tags: ["Storage"] },
    },
    async (req, reply) => {
      const { document_id, expiry_seconds } = req.body || {};
      if (!document_id) {
        throw new AppError({ statusCode: 400, code: "BAD_REQUEST", message: "document_id is required." });
      }
      const doc = await opts.repo.getKycDocument(document_id);
      if (!doc) {
        throw new AppError({ statusCode: 404, code: "AUTH_DOCUMENT_NOT_FOUND", message: "Document not found." });
      }
      const user = req.user!;
      const allowed =
        (user.is_platform_admin && hasAdmincorePermission(user, ADMINCORE_PERMISSION.identityDocuments)) ||
        doc.owner_id.toLowerCase() === user.zolexora_id?.toLowerCase() ||
        (!!doc.org_id && user.org_id?.toLowerCase() === doc.org_id.toLowerCase() && isOrgAdmin(user.role));
      if (!allowed) throw forbidden("You cannot access this document.");

      return reply.send(await opts.kycStorage.signedGetUrl(doc.storage_key, expiry_seconds));
    },
  );
}
