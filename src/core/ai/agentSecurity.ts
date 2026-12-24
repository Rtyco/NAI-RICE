import type { AgentProviderKind, AgentTrustLevel } from './types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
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

export function requiresApiKey(provider: AgentProviderKind, baseUrl: string): boolean {
  if (provider !== 'openai-compat') return true;
  const check = validateAgentEndpointUrl(provider, baseUrl);
  return check.ok ? !check.isLocal : true;
}
