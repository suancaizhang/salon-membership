import { expect, it } from 'vitest';
import { RealWechatLogin } from '../apps/api/src/wechat';

it('真实微信登录使用商家AppID交换一次性code，只输出身份，不输出session_key', async () => {
  const gateway = new RealWechatLogin('wx-merchant-test', 'test-secret', async input => {
    const url = new URL(input.toString());
    expect(url.origin + url.pathname).toBe('https://api.weixin.qq.com/sns/jscode2session');
    expect(url.searchParams.get('js_code')).toBe('one-time-code');
    expect(url.searchParams.get('appid')).toBe('wx-merchant-test');
    return Response.json({ openid: 'openid-for-this-app', session_key: 'not-for-client' });
  });
  expect(await gateway.exchange('one-time-code')).toEqual({ provider: 'wechat', appId: 'wx-merchant-test', subjectId: 'openid-for-this-app' });
});

it('微信返回异常格式时提供可重试错误，不把上游或secret暴露给客户端', async () => {
  const gateway = new RealWechatLogin('wx-merchant-test', 'sensitive-value', async () => Response.json(null));
  await expect(gateway.exchange('code')).rejects.toMatchObject({ code: 'WECHAT_UNAVAILABLE', status: 503 });
});

it('微信拒绝code或网络故障时不产生登录身份', async () => {
  const rejected = new RealWechatLogin('wx-merchant-test', 'secret', async () => Response.json({ errcode: 40029, errmsg: 'invalid code' }));
  await expect(rejected.exchange('code')).rejects.toMatchObject({ code: 'WECHAT_LOGIN_REJECTED' });
  const unavailable = new RealWechatLogin('wx-merchant-test', 'secret', async () => { throw new Error('upstream network contains sensitive-url'); });
  await expect(unavailable.exchange('code')).rejects.toMatchObject({ code: 'WECHAT_UNAVAILABLE', message: '微信登录暂不可用，请稍后重试' });
});
