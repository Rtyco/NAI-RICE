import {
  AGENT_MODEL_CATALOG,
  type AgentKeyStatus,
  type AgentSettings,
  type AgentModelOption,
  type AgentProviderKind,
  type AgentTrustLevel,
  type VertexAuthMode,
} from './types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const LOCATION_RE = /^[a-z0-9-]+$/;

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  return LOOPBACK_HOSTS.has(clean);
}

export type EndpointValidation =
  | {
      ok: true;
      url: string;
      isLocal: boolean;
      trust: AgentTrustLevel;
      notice: string;
    }
  | {
      ok: false;
      error: string;
    };

export function validateAgentEndpointUrl(
  provider: AgentProviderKind,
  rawBaseUrl: string,
): EndpointValidation {
  if (provider === 'copilot')
    return {
      ok: true,
      url: 'https://github.com/copilot',
      isLocal: false,
      trust: 'cloud-paid',
      notice:
        'GitHub Copilot으로 요청 내용이 전송됩니다. 구독 사용량이 차감되거나 추가 요금이 발생할 수 있습니다.',
    };
  if (provider === 'gemini') {
    return {
      ok: true,
      url: 'https://generativelanguage.googleapis.com/v1beta',
      isLocal: false,
      trust: 'cloud-caution',
      notice:
        'Google Gemini API: 유료 결제 계정·Vertex AI는 학습에서 제외되지만, AI Studio 무료 티어는 모델 개선·검토에 쓰일 수 있습니다.',
    };
  }
  if (provider === 'vertex') {
    return {
      ok: true,
      url: 'https://aiplatform.googleapis.com/v1',
      isLocal: false,
      trust: 'cloud-paid',
      notice:
        'Google Vertex AI: Google Cloud 기업용 약관에 따라 고객 데이터는 모델 학습에서 제외됩니다. 단, Google Cloud 서비스·콘텐츠 정책은 적용됩니다.',
    };
  }
  if (provider === 'anthropic') {
    return {
      ok: true,
      url: 'https://api.anthropic.com/v1',
      isLocal: false,
      trust: 'cloud-paid',
      notice:
        'Anthropic API: 상용 API 입력·출력은 기본 학습에서 제외됩니다. 단, 서비스 이용 약관 및 콘텐츠 정책은 적용됩니다.',
    };
  }

  const trimmed = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'OpenAI 호환 엔드포인트 주소(Base URL)를 입력하십시오.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '올바른 URL 형식이 아닙니다. 예: http://127.0.0.1:11434/v1' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URL에 사용자 이름이나 비밀번호를 포함할 수 없습니다.' };
  }
  const local = isLoopbackHost(parsed.hostname);
  if (parsed.protocol === 'http:') {
    if (!local) {
      return {
        ok: false,
        error:
          '보안을 위해 로컬 주소(127.0.0.1 · localhost) 외에는 암호화된 https:// 주소만 허용합니다.',
      };
    }
  } else if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'http://(로컬 전용) 또는 https:// 주소만 사용할 수 있습니다.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (local) {
    return {
      ok: true,
      url: trimmed,
      isLocal: true,
      trust: 'local',
      notice:
        '로컬 AI: 모든 프롬프트와 데이터가 이 PC 안에서만 처리되며 외부 학습 위험이 없습니다.',
    };
  }
  if (host === 'api.openai.com') {
    return {
      ok: true,
      url: trimmed,
      isLocal: false,
      trust: 'cloud-paid',
      notice:
        'OpenAI API: API 입력·출력은 기본 학습에서 제외됩니다. 단, 서비스 이용 약관 및 콘텐츠 정책은 적용됩니다.',
    };
  }
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    return {
      ok: true,
      url: trimmed,
      isLocal: false,
      trust: 'cloud-caution',
      notice:
        'OpenRouter: 무료(:free) 모델이나 기본 라우터는 프롬프트가 로깅·학습될 수 있습니다. 계정에서 Zero Data Retention 설정을 확인하십시오.',
    };
  }
  return {
    ok: true,
    url: trimmed,
    isLocal: false,
    trust: 'cloud-caution',
    notice:
      '사용자 지정 HTTPS API: 해당 API 제공자의 데이터 보관·학습 정책과 콘텐츠 약관을 확인하십시오.',
  };
}

export function compatibleAddress(baseUrl: string) {
  const endpoint = validateAgentEndpointUrl('openai-compat', baseUrl);
  return endpoint.ok ? new URL(endpoint.url).href.replace(/\/+$/, '') : '';
}

export function agentKeyScope(agent: AgentSettings) {
  if (agent.provider === 'openai-compat')
    return 'openai-compat:' + compatibleAddress(agent.baseUrl);
  if (agent.provider === 'vertex') return 'vertex:' + agent.vertexAuthMode;
  return agent.provider;
}

export function agentKeyPreview(status: AgentKeyStatus, agent: AgentSettings) {
  if (agent.provider === 'openai-compat')
    return status.compatiblePreviews?.[compatibleAddress(agent.baseUrl)] ?? '';
  if (agent.provider === 'vertex')
    return agent.vertexAuthMode === 'service-account'
      ? (status.vertexAccount?.clientEmail ?? '')
      : (status.vertexApiKeyPreview ?? '');
  return status.previews[agent.provider];
}

export function requiresApiKey(provider: AgentProviderKind, baseUrl: string): boolean {
  if (provider !== 'openai-compat') return true;
  const check = validateAgentEndpointUrl(provider, baseUrl);
  return check.ok ? !check.isLocal : true;
}

export type VertexServiceAccount = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
};

/** 서비스 계정 JSON을 검증하고 SSRF 방지를 위해 token_uri를 Google 도메인으로 제한한다. */
export function parseVertexServiceAccountJson(raw: string): VertexServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('올바른 JSON 파일 형식이 아닙니다.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('서비스 계정 JSON 최상위가 객체가 아닙니다.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.type !== undefined && obj.type !== 'service_account') {
    throw new Error('Google Cloud 서비스 계정(service_account) JSON 파일이 아닙니다.');
  }
  const projectId = typeof obj.project_id === 'string' ? obj.project_id.trim() : '';
  const clientEmail = typeof obj.client_email === 'string' ? obj.client_email.trim() : '';
  const privateKey = typeof obj.private_key === 'string' ? obj.private_key.trim() : '';
  const tokenUri =
    typeof obj.token_uri === 'string' && obj.token_uri.trim()
      ? obj.token_uri.trim()
      : DEFAULT_GOOGLE_TOKEN_URI;

  if (!projectId) throw new Error('서비스 계정 JSON에 project_id가 없습니다.');
  if (!clientEmail || !clientEmail.includes('@')) {
    throw new Error('서비스 계정 JSON에 올바른 client_email이 없습니다.');
  }
  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) {
    throw new Error('서비스 계정 JSON에 RSA 개인 키(private_key)가 없습니다.');
  }

  let parsedUri: URL;
  try {
    parsedUri = new URL(tokenUri);
  } catch {
    throw new Error('서비스 계정 JSON의 token_uri 형식이 올바르지 않습니다.');
  }
  const host = parsedUri.hostname.toLowerCase();
  if (
    parsedUri.protocol !== 'https:' ||
    (host !== 'oauth2.googleapis.com' && !host.endsWith('.googleapis.com'))
  ) {
    throw new Error('보안을 위해 Google 공식 token_uri(googleapis.com)만 허용합니다.');
  }

  return { projectId, clientEmail, privateKey, tokenUri };
}

export function buildVertexGenerateUrl(
  projectId: string,
  location: string,
  model: string,
  authMode: VertexAuthMode,
  stream = false,
): string {
  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const cleanModel = encodeURIComponent(model.trim());
  if (authMode === 'api-key') {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${cleanModel}:${action}`;
  }
  const cleanProject = projectId.trim();
  if (!cleanProject) {
    throw new Error(
      'Vertex AI 프로젝트 ID가 비어 있습니다. 서비스 계정 JSON을 불러오거나 직접 입력하십시오.',
    );
  }
  const cleanLocation = location.trim().toLowerCase() || 'global';
  if (!LOCATION_RE.test(cleanLocation)) {
    throw new Error(
      'Vertex AI 리전 형식이 올바르지 않습니다. 예: global, us-central1, asia-northeast3',
    );
  }
  const host =
    cleanLocation === 'global'
      ? 'aiplatform.googleapis.com'
      : `${cleanLocation}-aiplatform.googleapis.com`;
  return `https://${host}/v1/projects/${encodeURIComponent(cleanProject)}/locations/${encodeURIComponent(cleanLocation)}/publishers/google/models/${cleanModel}:${action}`;
}

function presetKeyFor(provider: AgentProviderKind, baseUrl: string): string {
  if (provider !== 'openai-compat') return provider;
  const clean = baseUrl.trim().toLowerCase();
  if (clean.includes('11434')) return 'ollama';
  if (clean.includes('1234')) return 'lmstudio';
  if (clean.includes('api.openai.com')) return 'openai';
  if (clean.includes('openrouter.ai')) return 'openrouter';
  if (clean.includes('deepseek.com')) return 'deepseek';
  return 'openai';
}

export function catalogModelsFor(provider: AgentProviderKind, baseUrl: string): AgentModelOption[] {
  return AGENT_MODEL_CATALOG[presetKeyFor(provider, baseUrl)] ?? [];
}
