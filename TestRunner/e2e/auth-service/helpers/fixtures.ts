export const FIXTURES = {
  turnstile: {
    valid: "0.valid-cf-turnstile-token",
    invalid: "0.invalid-cf-turnstile-token",
    timeoutDuplicate: "0.timeout-or-duplicate-token",
  },
  uids: {
    consumer: "00000000-0000-4000-8000-000000000001",
    defaultOrg: "00000000-0000-4000-8000-00000000000a",
    secondOrg: "00000000-0000-4000-8000-00000000000b",
    dispatcher: "00000000-0000-4000-8000-000000000101",
    admin: "00000000-0000-4000-8000-000000000201",
  },
  ids: {
    validUser: "u8k9m4p2w7y3x@zolexora.com",
    validOrg: "org.4b8t9m2k7y4x@zolexora.com",
    validOrgLowercase: "org.4b8t9m2k7y4x@zolexora.com",
    validOrgUppercase: "ORG.4B8T9M2K7Y4X@ZOLEXORA.COM",
    secondOrg: "org.9z8y7x6w5v4u@zolexora.com",
    dispatcher: "u7k2m9p4w2y8x@zolexora.com",
    legacyUser: "ZX-8K9M-4P2W-7Y3X",
    legacyOrg: "ZX-ORG-4B8T-9M2K-7Y4X",
    invalidAmbiguousOrg: "ZX-ORG-0000-IIII-OOOO",
    invalidFormatOrg: "ORG-12345",
  },
  emails: {
    publicUser: "consumer@clarityfi.app",
    enterpriseUser: "ops@zolexora-logistics.com",
    adminUser: "superadmin@zolexora.com",
    webmailList: [
      "dispatcher@gmail.com",
      "admin@yahoo.com",
      "support@hotmail.com",
      "driver@outlook.com",
      "logistics@icloud.com",
    ],
    corporateList: [
      "dispatcher@zolexora.com",
      "admin@acme-transport.com",
      "fleet@speedy-logistics.org",
    ],
  },
  passwords: {
    standard: "CorporateSecurePass123!",
    admin: "MasterSuperadminSecret2026!",
    short11Chars: "ShortP@ss11", // 11 chars -> violation
    exact12Chars: "Valid12Pass!", // 12 chars -> valid
    max1024Bytes: "A".repeat(1024), // 1024 bytes -> valid
    tooLong1025Bytes: "A".repeat(1025), // 1025 bytes -> violation
  },
  products: {
    consumer: ["clarityfi", "marketplace", "maunkavach"],
    enterprise: ["fleetcores", "ims", "erp"],
  },
  storage: {
    allowedMimes: ["application/pdf", "image/png", "image/jpeg", "image/webp"],
    forbiddenMimes: ["application/zip", "application/x-msdownload", "text/javascript", "application/x-sh"],
    maxFileSize: 10 * 1024 * 1024, // 10MB
    exceededFileSize: 10 * 1024 * 1024 + 1024, // 10.001MB
  },
};
