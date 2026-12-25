import type { BilingualText, Locale } from '@/src/types/domain';

export type ErrorCategory =
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'VALIDATION'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'BUSINESS_RULE'
  | 'INFRASTRUCTURE';

export type ErrorCode =
  | 'AUTH_UNAUTHORIZED'
  | 'AUTH_FORBIDDEN'
  | 'AUTH_SESSION_REVOKED'
  | 'VALIDATION_FAILED'
  | 'LAST_ADMIN_PROTECTED'
  | 'STOCK_INSUFFICIENT'
  | 'SELF_APPROVAL_FORBIDDEN'
  | 'SELF_APPROVAL_THRESHOLD_EXCEEDED'
  | 'CAPACITY_EXCEEDED'
  | 'COUNT_SESSION_LOCKED'
  | 'BUDGET_EXCEEDED'
  | 'OVER_RECEIVING_FORBIDDEN'
  | 'OVER_RETURN_FORBIDDEN'
  | 'REVISION_PENDING_CONFLICT'
  | 'CREDIT_LIMIT_EXCEEDED'
  | 'WALK_IN_CREDIT_FORBIDDEN'
  | 'DISCOUNT_LIMIT_EXCEEDED'
  | 'CASH_SESSION_ALREADY_OPEN'
  | 'CASH_SESSION_CLOSED'
  | 'SALE_ALREADY_VOIDED'
  | 'WAYBILL_AWB_MISMATCH'
  | 'REFERENCED_RECORD_PROTECTED'
  | 'CONFLICT_DUPLICATE'
  | 'NOT_FOUND'
  | 'PAYMENT_AMBIGUOUS_STATE'
  | 'OVERPAYMENT_FORBIDDEN'
  | 'PAYMENT_REVERSED'
  | 'UNBALANCED_JOURNAL_ENTRY'
  | 'FINANCIAL_PERIOD_CLOSED'
  | 'DUPLICATE_LEDGER_POSTING'
  | 'FILE_TYPE_NOT_ALLOWED'
  | 'FILE_TOO_LARGE'
  | 'BACKUP_INVALID'
  | 'CONFIG_MISSING'
  | 'FEATURE_DISABLED'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

interface ErrorDefinition {
  httpStatus: number;
  category: ErrorCategory;
  isRetryable: boolean;
  messages: BilingualText;
}

const ERROR_CATALOG: Record<ErrorCode, ErrorDefinition> = {
  AUTH_UNAUTHORIZED: {
    httpStatus: 401,
    category: 'AUTHENTICATION',
    isRetryable: false,
    messages: {
      en: 'Authentication is required to access this resource.',
      km: 'តម្រូវឱ្យចូលប្រើប្រាស់គណនីជាមុនសិន។',
    },
  },
  AUTH_FORBIDDEN: {
    httpStatus: 403,
    category: 'AUTHORIZATION',
    isRetryable: false,
    messages: {
      en: 'You do not have permission to perform this action.',
      km: 'អ្នកមិនមានសិទ្ធិអនុវត្តសកម្មភាពនេះទេ។',
    },
  },
  AUTH_SESSION_REVOKED: {
    httpStatus: 401,
    category: 'AUTHENTICATION',
    isRetryable: false,
    messages: {
      en: 'Your session has expired or was terminated. Please sign in again.',
      km: 'សម័យប្រើប្រាស់របស់អ្នកត្រូវបានបញ្ចប់។ សូមចូលម្តងទៀត។',
    },
  },
  VALIDATION_FAILED: {
    httpStatus: 400,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'The submitted data failed validation checks.',
      km: 'ទិន្នន័យដែលបានបញ្ចូលមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
    },
  },
  LAST_ADMIN_PROTECTED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Cannot remove or deactivate the final active Admin account.',
      km: 'មិនអាចលុប ឬបិទដំណើរការគណនី Admin សកម្មចុងក្រោយបានទេ។',
    },
  },
  STOCK_INSUFFICIENT: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Insufficient available stock for this operation. Negative inventory is not permitted.',
      km: 'ស្តុកដែលមានមិនគ្រប់គ្រាន់សម្រាប់ប្រតិបត្តិការនេះទេ។ មិនអនុញ្ញាតឱ្យស្តុកអវិជ្ជមានឡើយ។',
    },
  },
  SELF_APPROVAL_FORBIDDEN: {
    httpStatus: 403,
    category: 'AUTHORIZATION',
    isRetryable: false,
    messages: {
      en: 'Requesters cannot approve their own submission.',
      km: 'អ្នកស្នើសុំមិនអាចអនុម័តសំណើរបស់ខ្លួនឯងបានទេ។',
    },
  },
  SELF_APPROVAL_THRESHOLD_EXCEEDED: {
    httpStatus: 403,
    category: 'AUTHORIZATION',
    isRetryable: false,
    messages: {
      en: 'Admin self-approval exceeds the configured threshold amount and requires another Admin to approve.',
      km: 'ការអនុម័តដោយខ្លួនឯងរបស់ Admin លើសពីកម្រិតទឹកប្រាក់អនុញ្ញាត។ ត្រូវការ Admin ផ្សេងទៀតដើម្បីអនុម័ត។',
    },
  },
  CAPACITY_EXCEEDED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Selected warehouse location exceeds configured PCS, volume, or weight capacity.',
      km: 'ទីតាំងឃ្លាំងដែលបានជ្រើសរើសលើសចំណុះ PCS មាឌ ឬទម្ងន់ដែលបានកំណត់។',
    },
  },
  COUNT_SESSION_LOCKED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Operations are temporarily locked by an active Mode A Stock Count session.',
      km: 'ប្រតិបត្តិការត្រូវបានចាក់សោជាបណ្តោះអាសន្នដោយសារវគ្គរាប់ស្តុក Mode A កំពុងដំណើរការ។',
    },
  },
  BUDGET_EXCEEDED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Purchase amount exceeds the remaining available purchase budget.',
      km: 'ទឹកប្រាក់បញ្ជាទិញលើសពីថវិកាដែលនៅសល់។',
    },
  },
  OVER_RECEIVING_FORBIDDEN: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Received quantity exceeds the remaining ordered quantity on this purchase order.',
      km: 'ចំនួនទទួលទំនិញលើសពីចំនួនដែលបានបញ្ជាទិញនៅសល់។',
    },
  },
  OVER_RETURN_FORBIDDEN: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Return quantity exceeds the eligible received or sold quantity.',
      km: 'ចំនួនប្រគល់ត្រឡប់លើសពីចំនួនទំនិញដែលអាចប្រគល់វិញបាន។',
    },
  },
  REVISION_PENDING_CONFLICT: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'A pending revision already exists for this purchase order.',
      km: 'មានសំណើកែប្រែការបញ្ជាទិញកំពុងរង់ចាំអនុម័តរួចហើយ។',
    },
  },
  CREDIT_LIMIT_EXCEEDED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Customer available credit is insufficient for this unpaid balance.',
      km: 'ឥណទានដែលនៅសល់របស់អតិថិជនមិនគ្រប់គ្រាន់សម្រាប់ការជំពាក់នេះទេ។',
    },
  },
  WALK_IN_CREDIT_FORBIDDEN: {
    httpStatus: 400,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Walk-in customers must complete full immediate payment.',
      km: 'អតិថិជនទូទៅ (Walk-in) ត្រូវបង់ប្រាក់ពេញភ្លាមៗ មិនអនុញ្ញាតឱ្យជំពាក់ទេ។',
    },
  },
  DISCOUNT_LIMIT_EXCEEDED: {
    httpStatus: 403,
    category: 'AUTHORIZATION',
    isRetryable: false,
    messages: {
      en: 'Requested discount exceeds the configured limit for your role.',
      km: 'ការបញ្ចុះតម្លៃដែលបានស្នើសុំលើសពីកម្រិតកំណត់សម្រាប់តួនាទីរបស់អ្នក។',
    },
  },
  CASH_SESSION_ALREADY_OPEN: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'Only one active cash session is allowed per register at a time.',
      km: 'បញ្ជរគិតលុយនីមួយៗអនុញ្ញាតឱ្យបើកវគ្គសាច់ប្រាក់សកម្មតែមួយប៉ុណ្ណោះក្នុងពេលតែមួយ។',
    },
  },
  CASH_SESSION_CLOSED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'This cash session is closed and cannot accept new transactions.',
      km: 'វគ្គសាច់ប្រាក់នេះត្រូវបានបិទរួចហើយ មិនអាចទទួលប្រតិបត្តិការថ្មីបានទេ។',
    },
  },
  SALE_ALREADY_VOIDED: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'This sale invoice is already voided or has an active void decision.',
      km: 'វិក្កយបត្រលក់នេះត្រូវបានបោះបង់រួចហើយ។',
    },
  },
  WAYBILL_AWB_MISMATCH: {
    httpStatus: 400,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'Scanned top/bottom barcodes do not match the entered AWB number.',
      km: 'លេខបាកូដផ្នែកខាងលើ និងខាងក្រោមមិនត្រូវគ្នាជាមួយលេខ AWB ដែលបានបញ្ចូលទេ។',
    },
  },
  REFERENCED_RECORD_PROTECTED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'This record is referenced by existing history and cannot be deleted; deactivate it instead.',
      km: 'ទិន្នន័យនេះត្រូវបានប្រើប្រាស់ក្នុងប្រវត្តិរួចហើយ មិនអាចលុបបានទេ; សូមផ្អាកដំណើរការជំនួសវិញ។',
    },
  },
  CONFLICT_DUPLICATE: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'A record with this unique identifier already exists.',
      km: 'ទិន្នន័យដែលមានលេខសម្គាល់នេះមានរួចហើយ។',
    },
  },
  NOT_FOUND: {
    httpStatus: 404,
    category: 'NOT_FOUND',
    isRetryable: false,
    messages: {
      en: 'The requested record could not be found.',
      km: 'រកមិនឃើញទិន្នន័យដែលបានស្នើសុំទេ។',
    },
  },
  PAYMENT_AMBIGUOUS_STATE: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Payment status could not be confirmed. Do not retry automatically without verifying allocations.',
      km: 'មិនអាចបញ្ជាក់ស្ថានភាពទូទាត់បានទេ។ សូមផ្ទៀងផ្ទាត់ការបែងចែកមុននឹងសាកល្បងម្តងទៀត។',
    },
  },
  OVERPAYMENT_FORBIDDEN: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Payment or allocation amount exceeds the remaining unpaid obligation balance.',
      km: 'ចំនួនទឹកប្រាក់ទូទាត់ ឬការបែងចែកលើសពីសមតុល្យបំណុលដែលនៅសល់។',
    },
  },
  PAYMENT_REVERSED: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'This payment has already been reversed.',
      km: 'ការទូទាត់នេះត្រូវបានត្រឡប់វិញរួចហើយ។',
    },
  },
  UNBALANCED_JOURNAL_ENTRY: {
    httpStatus: 400,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'Journal entry is unbalanced: Total Debit must equal Total Credit.',
      km: 'ទិន្នន័យគណនេយ្យមិនមានតុល្យភាពទេ៖ សរុបឥណពន្ធ (Debit) ត្រូវតែស្មើនឹងសរុបឥណទាន (Credit)។',
    },
  },
  FINANCIAL_PERIOD_CLOSED: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'The target financial period is closed and locked against new postings.',
      km: 'គ្រាគណនេយ្យគោលដៅត្រូវបានបិទរួចហើយ មិនអាចកត់ត្រាប្រតិបត្តិការថ្មីបានទេ។',
    },
  },
  DUPLICATE_LEDGER_POSTING: {
    httpStatus: 409,
    category: 'CONFLICT',
    isRetryable: false,
    messages: {
      en: 'A ledger journal entry already exists for this transaction reference.',
      km: 'កំណត់ត្រាគណនេយ្យសម្រាប់ប្រតិបត្តិការនេះមានរួចហើយ។',
    },
  },
  FILE_TYPE_NOT_ALLOWED: {
    httpStatus: 400,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'Uploaded file type is not permitted by storage policy.',
      km: 'ប្រភេទឯកសារដែលបានផ្ទុកឡើងមិនត្រូវបានអនុញ្ញាតតាមគោលការណ៍ប្រព័ន្ធទេ។',
    },
  },
  FILE_TOO_LARGE: {
    httpStatus: 400,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'Uploaded file exceeds the configured maximum file size limit.',
      km: 'ទំហំឯកសារលើសពីដែនកំណត់អតិបរមាដែលបានកំណត់។',
    },
  },
  BACKUP_INVALID: {
    httpStatus: 409,
    category: 'BUSINESS_RULE',
    isRetryable: false,
    messages: {
      en: 'Backup validation or schema compatibility check failed.',
      km: 'ការផ្ទៀងផ្ទាត់ឯកសារបម្រុងទុក ឬភាពឆបគ្នាមិនជោគជ័យទេ។',
    },
  },
  CONFIG_MISSING: {
    httpStatus: 503,
    category: 'INFRASTRUCTURE',
    isRetryable: true,
    messages: {
      en: 'Required external service configuration is missing.',
      km: 'ខ្វះការកំណត់រចនាសម្ព័ន្ធសេវាកម្មខាងក្រៅដែលចាំបាច់។',
    },
  },
  FEATURE_DISABLED: {
    httpStatus: 403,
    category: 'AUTHORIZATION',
    isRetryable: false,
    messages: {
      en: 'This feature is currently disabled in System Settings.',
      km: 'មុខងារនេះត្រូវបានបិទនៅក្នុងការកំណត់ប្រព័ន្ធ (System Settings)។',
    },
  },
  RATE_LIMITED: {
    httpStatus: 429,
    category: 'INFRASTRUCTURE',
    isRetryable: true,
    messages: {
      en: 'Too many requests. Please wait a moment before trying again.',
      km: 'សំណើច្រើនពេក។ សូមរង់ចាំបន្តិច មុនពេលព្យាយាមម្តងទៀត។',
    },
  },
  PAYLOAD_TOO_LARGE: {
    httpStatus: 413,
    category: 'VALIDATION',
    isRetryable: false,
    messages: {
      en: 'Request payload exceeds the maximum allowed size limit.',
      km: 'ទំហំទិន្នន័យសំណើលើសពីដែនកំណត់អតិបរមាដែលអនុញ្ញាត។',
    },
  },
  INTERNAL_ERROR: {
    httpStatus: 500,
    category: 'INFRASTRUCTURE',
    isRetryable: false,
    messages: {
      en: 'An unexpected system error occurred. Please try again.',
      km: 'មានបញ្ហាប្រព័ន្ធកើតឡើង។ សូមព្យាយាមម្តងទៀត។',
    },
  },
};

export interface PublicErrorPayload {
  ok: false;
  error: {
    code: ErrorCode;
    category: ErrorCategory;
    message: string;
    messages: BilingualText;
    isRetryable: boolean;
    details?: Record<string, string[]>;
  };
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly category: ErrorCategory;
  public readonly httpStatus: number;
  public readonly isRetryable: boolean;
  public readonly messages: BilingualText;
  public readonly details?: Record<string, string[]>;

  constructor(
    code: ErrorCode,
    options?: {
      message?: string;
      messages?: Partial<BilingualText>;
      details?: Record<string, string[]>;
      cause?: unknown;
    },
  ) {
    const def = ERROR_CATALOG[code];
    const resolvedMessages: BilingualText = {
      en: options?.messages?.en ?? options?.message ?? def.messages.en,
      km: options?.messages?.km ?? def.messages.km,
    };

    super(resolvedMessages.en, { cause: options?.cause });
    this.name = 'AppError';
    this.code = code;
    this.category = def.category;
    this.httpStatus = def.httpStatus;
    this.isRetryable = def.isRetryable;
    this.messages = resolvedMessages;
    this.details = options?.details;
  }

  public toPublicPayload(locale: Locale = 'km'): PublicErrorPayload {
    return {
      ok: false,
      error: {
        code: this.code,
        category: this.category,
        message: this.messages[locale],
        messages: this.messages,
        isRetryable: this.isRetryable,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export function normalizeUnknownError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error && typeof error === 'object') {
    const bodyErr = error as { type?: string; status?: number; statusCode?: number };
    if (bodyErr.type === 'entity.too.large' || bodyErr.status === 413 || bodyErr.statusCode === 413) {
      return new AppError('PAYLOAD_TOO_LARGE', { cause: error });
    }
    if (bodyErr.type === 'entity.parse.failed') {
      return new AppError('VALIDATION_FAILED', {
        messages: {
          en: 'Malformed JSON request body.',
          km: 'ទម្រង់ទិន្នន័យ JSON មិនត្រឹមត្រូវទេ។',
        },
        cause: error,
      });
    }
  }
  return new AppError('INTERNAL_ERROR', { cause: error });
}
