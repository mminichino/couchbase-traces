export type DataApiErrorType =
  | 'resource_already_exists_exception'
  | 'version_conflict_engine_exception'
  | 'document_missing_exception'
  | 'index_not_found_exception'
  | 'resource_not_found_exception'
  | 'mapper_parsing_exception'
  | 'parsing_exception'
  | 'illegal_argument_exception'
  | 'action_request_validation_exception'
  | 'authentication_exception'
  | 'security_exception'
  | 'payload_too_large_exception'
  | 'rejected_execution_exception'
  | 'timeout_exception'
  | 'internal_server_error';

export type DataApiErrorBody = {
  type: DataApiErrorType;
  reason: string;
  index?: string;
  id?: string;
};

export type DataApiErrorEnvelope = {
  error: DataApiErrorBody & {
    root_cause: DataApiErrorBody[];
  };
  status: number;
};

export class DataApiError extends Error {
  readonly status: number;
  readonly type: DataApiErrorType;
  readonly reason: string;
  readonly index?: string;
  readonly id?: string;

  constructor(opts: {
    status: number;
    type: DataApiErrorType;
    reason: string;
    index?: string;
    id?: string;
  }) {
    super(opts.reason);
    this.name = 'DataApiError';
    this.status = opts.status;
    this.type = opts.type;
    this.reason = opts.reason;
    this.index = opts.index;
    this.id = opts.id;
  }

  toBody(): DataApiErrorBody {
    return {
      type: this.type,
      reason: this.reason,
      ...(this.index !== undefined ? { index: this.index } : {}),
      ...(this.id !== undefined ? { id: this.id } : {}),
    };
  }

  toEnvelope(): DataApiErrorEnvelope {
    const body = this.toBody();
    return {
      error: {
        root_cause: [body],
        ...body,
      },
      status: this.status,
    };
  }
}
