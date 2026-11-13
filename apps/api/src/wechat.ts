import { BusinessError, type WechatLogin } from '@salon/business';

export class DevelopmentWechatLogin implements WechatLogin {
  constructor(private readonly client: 'merchant' | 'customer' = 'merchant') {}
  async exchange(identity: string) {
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(identity)) throw new BusinessError('INVALID_DEVELOPMENT_IDENTITY', '请选择有效的开发身份');
    return { provider: 'development' as const, appId: `development-${this.client}`, subjectId: identity };
  }
}

export class RealWechatLogin implements WechatLogin {
  constructor(private readonly appId: string, private readonly secret: string, private readonly request: typeof fetch = fetch) {}
  async exchange(code: string) {
    const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
    url.search = new URLSearchParams({ appid: this.appId, secret: this.secret, js_code: code, grant_type: 'authorization_code' }).toString();
    let payload: { openid?: unknown; errcode?: unknown };
    try {
      const response = await this.request(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('upstream response');
      payload = await response.json();
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid upstream payload');
    } catch {
      throw new BusinessError('WECHAT_UNAVAILABLE', '微信登录暂不可用，请稍后重试', 503);
    }
    if ((payload.errcode !== undefined && payload.errcode !== 0) || typeof payload.openid !== 'string' || !payload.openid) {
      throw new BusinessError('WECHAT_LOGIN_REJECTED', '微信登录凭证无效，请重新登录', 401);
    }
    // session_key and unionid are intentionally neither returned nor persisted.
    return { provider: 'wechat' as const, appId: this.appId, subjectId: payload.openid };
  }
}

