import {OperationCases,operationCaseError,BenefitTransfers,ExitHandovers} from '@salon/business';
import {Subscriptions,StoreOperations,operationError,SubscriptionRefunds,softwareRefundError} from '@salon/business';
import {Reconciliation} from '@salon/business';
import {MemberImports} from '@salon/business';
import {importUploadInput,importReviewInput,importConfirmInput} from '@salon/contracts';
import {ChannelRefunds} from '@salon/business';
import {PaymentResolutions} from '@salon/business';
import {MixedSettlements} from '@salon/business';
import type {AlipayPay} from '@salon/business';
import 'reflect-metadata';
import { Body, Catch, Controller, Get, Query, HttpCode, Inject, Module, Param, Post, Req, Res, type ArgumentsHost, type ExceptionFilter, HttpException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ApiBody, ApiTags, ApiCookieAuth, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { raw, json, type NextFunction, type Request, type Response } from 'express';
import {recoveryGate} from './recovery-gate';
import {PilotPrograms,pilotError} from '@salon/business';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { z, ZodError } from 'zod';
import { Payments, assertSimulationEnabled, type WechatPay } from '@salon/business';
import { configurePaymentInput, createPaymentInput, paymentCommandInput, simulationEventInput, customerPaymentInput,startCustomerPaymentInput } from '@salon/contracts';
import { BusinessError, Onboarding, StoreAccess, ServiceOrders, CashSettlement, OrderAdjustments, OwnerManagement, CashRefunds, MemberIdentity, MemberRecovery, PurchaseAgreements, CashTopups, StoredValueConsumption, PunchCards, BenefitRefunds, CardReturns } from '@salon/business';
import { createStoreInput, createCaseInput, grantCaseInput, publishServiceInput, saveServiceStaffInput, createWalkInInput, settleCashInput, dailySummaryDay, approvePriceInput, completeWaiverInput, recordExternalInput, requestCashRefundInput, completeCashRefundInput } from '@salon/contracts';
import type { Database } from '@salon/db';
import { DevelopmentWechatLogin, RealWechatLogin } from './wechat';
import { merchantDevelopmentInput as identityInput, type ApiMeta } from '@salon/contracts';
import { createMemberInput, searchMembersInput, enterCustomerStoreInput, requestMemberClaimInput, decideMemberClaimInput } from '@salon/contracts';
import { requestMemberRecoveryInput, decideMemberRecoveryInput, addRecoveryFieldNoteInput } from '@salon/contracts';
import { requestCardReturnInput, recordCardReturnInput, startCardReturnInput, reviewCardReturnInput, completeCardReturnInput, createBenefitRefundInput, completeBenefitRefundInput, cancelBenefitRefundInput, preparePunchCardInput, confirmPunchCardOfflineInput, reversePunchCardInput, cancelStoredValueInput, prepareStoredValueInput, confirmStoredValueInput, lookupStoredValueInput, reservePrepayInput, receiveTopupInput, cancelPrepayInput, publishSubjectInput, publishOfferInput, createPurchaseInput, confirmPurchaseInput, confirmOfflinePurchaseInput } from '@salon/contracts';

export interface ApplicationOptions {
  wechatPay?:WechatPay;
  alipay?:AlipayPay;
  simulationEnabled?: boolean;
  db: Database;
  encryptionKey: string;
  mode: 'development' | 'wechat';
  adminOrigin: string;
  ownerOrigin?: string;
  wechatAppId?: string;
  wechatSecret?: string;
  customerAppId?: string;
  customerSecret?: string;
  secureCookie?: boolean;
  now?: () => Date;
  // In-process integration harnesses may run many independent users through one loopback IP.
  // Runtime startup does not expose an override; the normal limit remains 20.
  loginRateLimit?: number;
}
const OPTIONS = Symbol('options');
const platformToken = (req: Request): string => typeof req.cookies?.platform_session === 'string' ? req.cookies.platform_session : '';
const merchantToken = (req: Request): string => /^Bearer [A-Za-z0-9_-]{43}$/.test(req.headers.authorization || '') ? req.headers.authorization!.slice(7) : '';
function assertOwnerRequest(req: Request, options: ApplicationOptions, write = false) {
  if (req.headers.authorization !== undefined) throw new BusinessError('AMBIGUOUS_CREDENTIALS', '请使用独立的店主管理会话', 400);
  const origin = req.headers.origin;
  if (!options.ownerOrigin || (write ? origin !== options.ownerOrigin : origin !== undefined && origin !== options.ownerOrigin)
    || req.headers['sec-fetch-site'] === 'cross-site') throw new BusinessError('ORIGIN_DENIED', '请从店主管理工作台发起操作', 403);
  if (write && !req.is('application/json')) throw new BusinessError('VALIDATION_ERROR', '请提交JSON请求', 400);
}
function ownerToken(req: Request, options: ApplicationOptions): string {
  assertOwnerRequest(req, options);
  return typeof req.cookies?.merchant_session === 'string' ? req.cookies.merchant_session : '';
}
const uuid = z.uuid();
const loginInput = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) }).strict();
const codeInput = z.object({ code: z.string().min(1).max(256) }).strict();
const invitationInput = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();

@Catch()
class HttpErrors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    error=pilotError(error)||operationError(error)||softwareRefundError(error)||operationCaseError(error)||error;
    if (error instanceof BusinessError) return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof ZodError) return res.status(400).json({ code: 'VALIDATION_ERROR', message: '请检查输入内容', fields: error.issues.map(i => ({ field: i.path.join('.'), message: i.message })) });
    if (error instanceof HttpException) {
      if (error.getStatus() === 400) return res.status(400).json({ code: 'INVALID_JSON', message: '请求格式不正确，请提交有效的JSON' });
      return res.status(error.getStatus()).json({ code: 'HTTP_ERROR', message: error.message });
    }
    // Never log authentication payloads or SQL parameter values.
    console.error('Unhandled API error:', error instanceof Error ? error.name : 'UnknownError');
    return res.status(500).json({ code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' });
  }
}

@ApiTags('T01 门店开通')
@Controller('api')
class OnboardingController {
  constructor(@Inject(Onboarding) private readonly onboarding: Onboarding, @Inject(OPTIONS) private readonly options: ApplicationOptions) {}

  @Get('health') health() { return { status: 'ok', slice: 'T31' }; }
  @Get('meta') meta(): ApiMeta { return { loginMode: this.options.mode, release: 'T31', businessEnabled: false }; }

  @Get('auth/platform/me') async me(@Req() req: Request) {
    const actor = await this.onboarding.authenticate(platformToken(req), 'platform');
    return { userId: actor.userId, role: actor.platformRole };
  }

  @Post('auth/platform/login') @HttpCode(200)
  @ApiBody({ schema: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string', format: 'password' } } } })
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = loginInput.parse(body);
    const session = await this.onboarding.loginAdmin(input.email, input.password);
    res.cookie('platform_session', session.token, { httpOnly: true, sameSite: 'strict', secure: this.options.secureCookie || false, path: '/api', expires: new Date(session.expiresAt) });
    return { expiresAt: session.expiresAt };
  }

  @Post('auth/platform/logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.onboarding.logout(platformToken(req), 'platform');
    res.clearCookie('platform_session', { path: '/api', httpOnly: true, sameSite: 'strict', secure: this.options.secureCookie || false });
    return { ok: true };
  }

  @Get('platform/stores') platformStores(@Req() req: Request) { return this.onboarding.listStores(platformToken(req), 'platform'); }

  @Post('platform/stores')
  @ApiBody({ schema: { type: 'object', required: ['requestId', 'name', 'address', 'contactName', 'contactPhone'], properties: {
    requestId: { type: 'string', format: 'uuid' }, name: { type: 'string' }, address: { type: 'string' }, contactName: { type: 'string' }, contactPhone: { type: 'string' },
  }, additionalProperties: false } })
  createStore(@Req() req: Request, @Body() body: unknown) { return this.onboarding.createStore(platformToken(req), createStoreInput.parse(body)); }

  @Post('platform/stores/:id/owner-invitation')
  ownerInvitation(@Req() req: Request, @Param('id') id: string) { return this.onboarding.createOwnerInvitation(platformToken(req), uuid.parse(id)); }

  @Post('auth/merchant/development') @HttpCode(200)
  async developmentLogin(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (this.options.mode !== 'development') throw new BusinessError('NOT_FOUND', '接口不存在', 404);
    const cookieSession = req.headers['x-merchant-session'] === 'cookie';
    if (cookieSession) assertOwnerRequest(req, this.options, true);
    else if (req.headers.origin !== undefined && req.headers.origin !== this.options.adminOrigin && req.headers.origin !== this.options.ownerOrigin)
      throw new BusinessError('ORIGIN_DENIED', '请从授权工作台发起登录', 403);
    const session = await this.onboarding.loginMerchant(identityInput.parse(body).identity);
    if (!cookieSession) return session;
    res.cookie('merchant_session', session.token, { httpOnly: true, sameSite: 'strict', secure: this.options.secureCookie || false, path: '/api', expires: new Date(session.expiresAt) });
    return { expiresAt: session.expiresAt };
  }

  @Post('auth/merchant/wechat') @HttpCode(200)
  wechatLogin(@Body() body: unknown) {
    if (this.options.mode !== 'wechat') throw new BusinessError('WECHAT_NOT_CONFIGURED', '尚未配置正式微信登录，请使用开发身份验收', 503);
    return this.onboarding.loginMerchant(codeInput.parse(body).code);
  }

  @Post('auth/merchant/logout') @HttpCode(200)
  async merchantLogout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (req.headers['x-merchant-session'] === 'cookie') {
      assertOwnerRequest(req, this.options, true);
      await this.onboarding.logout(ownerToken(req, this.options), 'merchant');
      res.clearCookie('merchant_session', { path: '/api', httpOnly: true, sameSite: 'strict', secure: this.options.secureCookie || false });
    } else await this.onboarding.logout(merchantToken(req), 'merchant');
    return { ok: true };
  }

  @Post('auth/customer/development') @HttpCode(200)
  customerDevelopment(@Body() body: unknown) {
    if (this.options.mode !== 'development') throw new BusinessError('NOT_FOUND', '接口不存在', 404);
    return this.onboarding.loginCustomer(identityInput.parse(body).identity);
  }

  @Post('auth/customer/wechat') @HttpCode(200)
  customerWechat(@Body() body: unknown) {
    if (this.options.mode !== 'wechat') throw new BusinessError('WECHAT_NOT_CONFIGURED', '尚未配置正式微信登录', 503);
    return this.onboarding.loginCustomer(codeInput.parse(body).code);
  }

  @Post('auth/customer/logout') @HttpCode(200)
  async customerLogout(@Req() req: Request) { await this.onboarding.logout(merchantToken(req), 'customer'); return { ok: true }; }

  @Get('merchant/stores') merchantStores(@Req() req: Request) { return this.onboarding.listStores(merchantToken(req), 'merchant'); }

  @Get('merchant/stores/:id') merchantStore(@Req() req: Request, @Param('id') id: string) { return this.onboarding.getStore(merchantToken(req), 'merchant', uuid.parse(id)); }

  @Post('merchant/owner-invitation') @HttpCode(200)
  accept(@Req() req: Request, @Body() body: unknown) { return this.onboarding.acceptOwnerInvitation(merchantToken(req), invitationInput.parse(body).code); }
}

@ApiTags('W01 店主管理只读')
@ApiCookieAuth('merchant_session')
@Controller('api/merchant/owner')
class OwnerController {
  constructor(@Inject(OwnerManagement) private readonly management: OwnerManagement, @Inject(OPTIONS) private readonly options: ApplicationOptions) {}
  @Get('stores') stores(@Req() req: Request) { return this.management.listStores(ownerToken(req, this.options)); }
  @Get('stores/:storeId/daily-summary/:day')
  daily(@Req() req: Request, @Param('storeId') storeId: string, @Param('day') day: string) {
    return this.management.getDailySummary(ownerToken(req, this.options), uuid.parse(storeId), dailySummaryDay.parse(day));
  }
  @Get('stores/:storeId/price-approvals')
  approvals(@Req() req: Request, @Param('storeId') storeId: string) {
    return this.management.listPriceApprovals(ownerToken(req, this.options), uuid.parse(storeId));
  }
}

@ApiTags('T02 员工权限')
@Controller('api/merchant')
class StaffController {
  constructor(@Inject(StoreAccess) private readonly access: StoreAccess) {}
  @Post('stores/:id/select') @HttpCode(200)
  select(@Req() req: Request, @Param('id') id: string) { return this.access.selectStore(merchantToken(req), uuid.parse(id)); }
  @Get('stores/:id/staff')
  staff(@Req() req: Request, @Param('id') id: string) { return this.access.listStaff(merchantToken(req), uuid.parse(id)); }
  @Post('stores/:id/cashier-invitation')
  invite(@Req() req: Request, @Param('id') id: string) { return this.access.inviteCashier(merchantToken(req), uuid.parse(id)); }
  @Post('cashier-invitation') @HttpCode(200)
  accept(@Req() req: Request, @Body() body: unknown) { return this.access.acceptCashier(merchantToken(req), invitationInput.parse(body).code); }
  @Post('stores/:id/staff/:staffId/disable') @HttpCode(200)
  async disable(@Req() req: Request, @Param('id') id: string, @Param('staffId') staffId: string) {
    await this.access.disableStaff(merchantToken(req), uuid.parse(id), uuid.parse(staffId)); return { ok: true };
  }
  @Get('stores/:id/members')
  members(@Req() req: Request, @Param('id') id: string) { return this.access.listMembers(merchantToken(req), uuid.parse(id)); }
  @Get('stores/:id/audit')
  audit(@Req() req: Request, @Param('id') id: string) { return this.access.listAudit(merchantToken(req), uuid.parse(id)); }
  @Get('stores/:id/cases')
  cases(@Req() req: Request, @Param('id') id: string) { return this.access.listCases(merchantToken(req), 'merchant', uuid.parse(id)); }
  @Post('stores/:id/cases/:caseId/grant') @HttpCode(200)
  async grant(@Req() req: Request, @Param('id') id: string, @Param('caseId') caseId: string, @Body() body: unknown) {
    await this.access.grantCase(merchantToken(req), uuid.parse(id), uuid.parse(caseId), grantCaseInput.parse(body)); return { ok: true };
  }
  @Post('stores/:id/cases/:caseId/revoke') @HttpCode(200)
  async revoke(@Req() req: Request, @Param('id') id: string, @Param('caseId') caseId: string) {
    await this.access.revokeCase(merchantToken(req), uuid.parse(id), uuid.parse(caseId)); return { ok: true };
  }
}

@ApiTags('T02 客服案件')
@Controller('api/platform')
class SupportController {
  constructor(@Inject(StoreAccess) private readonly access: StoreAccess) {}
  @Get('support-accounts') accounts(@Req() req: Request) { return this.access.listSupportAccounts(platformToken(req)); }
  @Get('cases') cases(@Req() req: Request) { return this.access.listCases(platformToken(req), 'platform'); }
  @Post('cases') create(@Req() req: Request, @Body() body: unknown) { return this.access.createCase(platformToken(req), createCaseInput.parse(body)); }
  @Get('cases/:id/members') members(@Req() req: Request, @Param('id') id: string) { return this.access.readCaseMembers(platformToken(req), uuid.parse(id)); }
  @Get('cases/:id/members/:memberId') member(@Req() req: Request, @Param('id') id: string, @Param('memberId') memberId: string) {
    return this.access.readCaseMember(platformToken(req), uuid.parse(id), uuid.parse(memberId));
  }
}

@ApiTags('T03 服务与散客单')
@Controller('api/merchant/stores/:storeId')
class ServiceOrdersController {
  constructor(@Inject(ServiceOrders) private readonly orders: ServiceOrders) {}
  @Get('services') services(@Req() req: Request,@Param('storeId') storeId:string) { return this.orders.listServices(merchantToken(req),uuid.parse(storeId)); }
  @Post('services') publish(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown) {
    return this.orders.publishService(merchantToken(req),uuid.parse(storeId),publishServiceInput.parse(body));
  }
  @Get('service-staff') staff(@Req() req:Request,@Param('storeId') storeId:string) { return this.orders.listServiceStaff(merchantToken(req),uuid.parse(storeId)); }
  @Post('service-staff') saveStaff(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown) {
    return this.orders.saveServiceStaff(merchantToken(req),uuid.parse(storeId),saveServiceStaffInput.parse(body));
  }
  @Post('orders') create(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown) {
    return this.orders.createWalkIn(merchantToken(req),uuid.parse(storeId),createWalkInInput.parse(body));
  }
  @Get('orders') list(@Req() req:Request,@Param('storeId') storeId:string) { return this.orders.listOrders(merchantToken(req),uuid.parse(storeId)); }
  @Get('orders/:id') detail(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string) { return this.orders.getOrder(merchantToken(req),uuid.parse(storeId),uuid.parse(id)); }
}

@ApiTags('T04 现金与基础日结')
@Controller('api/merchant/stores/:storeId')
class CashController {
  constructor(@Inject(CashSettlement) private readonly cash:CashSettlement) {}
  @Post('orders/:id/cash-settlement') @HttpCode(200)
  settle(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown) {
    return this.cash.settleCash(merchantToken(req),uuid.parse(storeId),uuid.parse(id),settleCashInput.parse(body));
  }
  @Post('orders/:id/external-receipt') @HttpCode(200)
  external(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown) {
    return this.cash.recordExternal(merchantToken(req),uuid.parse(storeId),uuid.parse(id),recordExternalInput.parse(body));
  }
  @Get('cash-receipts/:id') receipt(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string) {
    return this.cash.getReceipt(merchantToken(req),uuid.parse(storeId),uuid.parse(id));
  }
  @Get('daily-summary/:day') daily(@Req() req:Request,@Param('storeId') storeId:string,@Param('day') day:string) {
    return this.cash.getDailySummary(merchantToken(req),uuid.parse(storeId),dailySummaryDay.parse(day));
  }
}

@ApiTags('T05 改价与免单批准')
@Controller('api/merchant/stores/:storeId/orders/:id')
class OrderAdjustmentsController {
  constructor(@Inject(OrderAdjustments) private readonly adjustments:OrderAdjustments) {}
  @Post('price-approval') @HttpCode(200)
  approve(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown) {
    return this.adjustments.approvePrice(merchantToken(req),uuid.parse(storeId),uuid.parse(id),approvePriceInput.parse(body));
  }
  @Post('waiver-completion') @HttpCode(200)
  waiver(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown) {
    return this.adjustments.completeWaiver(merchantToken(req),uuid.parse(storeId),uuid.parse(id),completeWaiverInput.parse(body));
  }
}

@ApiTags('T06 现金退款申请')
@Controller('api/merchant/stores/:storeId/orders/:id/cash-refund')
class CashRefundRequestController {
  constructor(@Inject(CashRefunds) private readonly refunds: CashRefunds) {}
  @Get() async read(@Req() req: Request, @Param('storeId') storeId: string, @Param('id') id: string, @Res() res: Response) {
    return res.json(await this.refunds.getForOrder(merchantToken(req), uuid.parse(storeId), uuid.parse(id)));
  }
  @Post() @HttpCode(200)
  request(@Req() req: Request, @Param('storeId') storeId: string, @Param('id') id: string, @Body() body: unknown) {
    return this.refunds.request(merchantToken(req), uuid.parse(storeId), uuid.parse(id), requestCashRefundInput.parse(body));
  }
}

@ApiTags('T06 店主现金退款管理')
@ApiCookieAuth('merchant_session')
@Controller('api/merchant/owner/stores/:storeId/cash-refunds')
class OwnerCashRefundController {
  constructor(@Inject(CashRefunds) private readonly refunds: CashRefunds, @Inject(OPTIONS) private readonly options: ApplicationOptions) {}
  @Get() list(@Req() req: Request, @Param('storeId') storeId: string) {
    return this.refunds.listForOwner(ownerToken(req, this.options), uuid.parse(storeId));
  }
  @Get('day/:day') day(@Req() req: Request, @Param('storeId') storeId: string, @Param('day') day: string) {
    return this.refunds.listForOwner(ownerToken(req, this.options), uuid.parse(storeId), dailySummaryDay.parse(day));
  }
  @Get('order/:orderId') order(@Req() req: Request, @Param('storeId') storeId: string, @Param('orderId') orderId: string) {
    return this.refunds.listForOwner(ownerToken(req, this.options), uuid.parse(storeId), undefined, uuid.parse(orderId));
  }
  @Post('order/:orderId/request') @HttpCode(200)
  request(@Req() req: Request, @Param('storeId') storeId: string, @Param('orderId') orderId: string, @Body() body: unknown) {
    assertOwnerRequest(req, this.options, true);
    return this.refunds.request(ownerToken(req, this.options), uuid.parse(storeId), uuid.parse(orderId), requestCashRefundInput.parse(body), true);
  }
  @Post(':id/complete') @HttpCode(200)
  complete(@Req() req: Request, @Param('storeId') storeId: string, @Param('id') id: string, @Body() body: unknown) {
    assertOwnerRequest(req, this.options, true);
    return this.refunds.complete(ownerToken(req, this.options), uuid.parse(storeId), uuid.parse(id), completeCashRefundInput.parse(body));
  }
}

@ApiTags('T07 现场会员建档')
@Controller('api/merchant/stores/:storeId/member-directory')
class MerchantMembersController {
  constructor(@Inject(MemberIdentity) private readonly members: MemberIdentity) {}
  @Get() list(@Req() req: Request, @Param('storeId') storeId: string) { return this.members.list(merchantToken(req), uuid.parse(storeId)); }
  @Post() @HttpCode(200)
  create(@Req() req: Request, @Param('storeId') storeId: string, @Body() body: unknown) { return this.members.create(merchantToken(req), uuid.parse(storeId), createMemberInput.parse(body)); }
  @Post('search') @HttpCode(200)
  search(@Req() req: Request, @Param('storeId') storeId: string, @Body() body: unknown) { return this.members.list(merchantToken(req), uuid.parse(storeId), searchMembersInput.parse(body)); }
}

@ApiTags('T07 店主会员管理')
@ApiCookieAuth('merchant_session')
@Controller('api/merchant/owner/stores/:storeId')
class OwnerMembersController {
  constructor(@Inject(MemberIdentity) private readonly members: MemberIdentity, @Inject(OPTIONS) private readonly options: ApplicationOptions) {}
  @Get('member-directory') list(@Req() req: Request, @Param('storeId') storeId: string) { return this.members.list(ownerToken(req, this.options), uuid.parse(storeId), {}, true); }
  @Post('member-directory') @HttpCode(200)
  create(@Req() req: Request, @Param('storeId') storeId: string, @Body() body: unknown) {
    assertOwnerRequest(req, this.options, true);
    return this.members.create(ownerToken(req, this.options), uuid.parse(storeId), createMemberInput.parse(body), true);
  }
  @Post('member-directory/search') @HttpCode(200)
  search(@Req() req: Request, @Param('storeId') storeId: string, @Body() body: unknown) {
    assertOwnerRequest(req, this.options, true);
    return this.members.list(ownerToken(req, this.options), uuid.parse(storeId), searchMembersInput.parse(body), true);
  }
  @Get('member-claims') claims(@Req() req: Request, @Param('storeId') storeId: string) { return this.members.listClaims(ownerToken(req, this.options), uuid.parse(storeId)); }
  @Post('member-claims/:id/decision') @HttpCode(200)
  decide(@Req() req: Request, @Param('storeId') storeId: string, @Param('id') id: string, @Body() body: unknown) {
    assertOwnerRequest(req, this.options, true);
    return this.members.decideClaim(ownerToken(req, this.options), uuid.parse(storeId), uuid.parse(id), decideMemberClaimInput.parse(body));
  }
}

@ApiTags('T07 顾客门店与会员认领')
@Controller('api/customer')
class CustomerMembersController {
  constructor(@Inject(MemberIdentity) private readonly members: MemberIdentity) {}
  @Get('context') context(@Req() req: Request) { return this.members.getContext(merchantToken(req)); }
  @Post('stores/enter') @HttpCode(200)
  enter(@Req() req: Request, @Body() body: unknown) { return this.members.enterStore(merchantToken(req), enterCustomerStoreInput.parse(body)); }
  @Get('stores/:storeId/membership') membership(@Req() req: Request, @Param('storeId') storeId: string) { return this.members.getMembership(merchantToken(req), uuid.parse(storeId)); }
  @Post('stores/:storeId/member-claims') @HttpCode(200)
  claim(@Req() req: Request, @Param('storeId') storeId: string, @Body() body: unknown) { return this.members.requestClaim(merchantToken(req), uuid.parse(storeId), requestMemberClaimInput.parse(body)); }
}

@ApiTags('T08 顾客账户恢复申请')
@Controller('api/customer/stores/:storeId/member-recoveries')
class CustomerRecoveriesController {
  constructor(@Inject(MemberRecovery) private readonly recoveries: MemberRecovery) {}
  @Get() list(@Req() req: Request,@Param('storeId') storeId: string) { return this.recoveries.listCustomer(merchantToken(req),uuid.parse(storeId)); }
  @Post() @HttpCode(200)
  request(@Req() req: Request,@Param('storeId') storeId: string,@Body() body: unknown) { return this.recoveries.request(merchantToken(req),uuid.parse(storeId),requestMemberRecoveryInput.parse(body)); }
}
@ApiTags('T08 店主恢复与争议保护')
@ApiCookieAuth('merchant_session')
@Controller('api/merchant/owner/stores/:storeId/member-recoveries')
class OwnerRecoveriesController {
  constructor(@Inject(MemberRecovery) private readonly recoveries: MemberRecovery,@Inject(OPTIONS) private readonly options: ApplicationOptions) {}
  @Get() list(@Req() req: Request,@Param('storeId') storeId: string) { return this.recoveries.listOwner(ownerToken(req,this.options),uuid.parse(storeId)); }
  @Get(':id') detail(@Req() req: Request,@Param('storeId') storeId: string,@Param('id') id: string) { return this.recoveries.getCase(ownerToken(req,this.options),uuid.parse(storeId),uuid.parse(id)); }
  @Post(':id/decision') @HttpCode(200)
  decide(@Req() req: Request,@Param('storeId') storeId: string,@Param('id') id: string,@Body() body: unknown) {
    assertOwnerRequest(req,this.options,true);return this.recoveries.decide(ownerToken(req,this.options),uuid.parse(storeId),uuid.parse(id),decideMemberRecoveryInput.parse(body));
  }
}
@ApiTags('T08 现场恢复线索')
@Controller('api/merchant/stores/:storeId/member-recoveries/:id/field-notes')
class RecoveryFieldNotesController {
  constructor(@Inject(MemberRecovery) private readonly recoveries: MemberRecovery) {}
  @Post() @HttpCode(200)
  record(@Req() req: Request,@Param('storeId') storeId: string,@Param('id') id: string,@Body() body: unknown) { return this.recoveries.addFieldNote(merchantToken(req),uuid.parse(storeId),uuid.parse(id),addRecoveryFieldNoteInput.parse(body)); }
}

@Controller('api/merchant/owner/stores/:storeId')
class OwnerPurchasesController {
  constructor(@Inject(PurchaseAgreements) private readonly purchases:PurchaseAgreements,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
  @Get('offer-catalog') catalog(@Req() req:Request,@Param('storeId') storeId:string){return this.purchases.catalog(ownerToken(req,this.options),uuid.parse(storeId),true);}
  @Post('subject-versions') @HttpCode(200) subject(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.purchases.publishSubject(ownerToken(req,this.options),uuid.parse(storeId),publishSubjectInput.parse(body));}
  @Post('offer-versions') @HttpCode(200) offer(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.purchases.publishOffer(ownerToken(req,this.options),uuid.parse(storeId),publishOfferInput.parse(body));}
  @Get('purchases') list(@Req() req:Request,@Param('storeId') storeId:string){return this.purchases.listPurchases(ownerToken(req,this.options),uuid.parse(storeId),true);}
  @Post('purchases') @HttpCode(200) create(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.purchases.createPurchase(ownerToken(req,this.options),uuid.parse(storeId),createPurchaseInput.parse(body),true);}
  @Get('purchases/:id') detail(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string){return this.purchases.getPurchase(ownerToken(req,this.options),uuid.parse(storeId),uuid.parse(id),true);}
  @Post('purchases/:id/offline-confirmation') @HttpCode(200) confirm(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.purchases.confirmOffline(ownerToken(req,this.options),uuid.parse(storeId),uuid.parse(id),confirmOfflinePurchaseInput.parse(body),true);}
}
@Controller('api/merchant/stores/:storeId')
class MerchantPurchasesController {
  constructor(@Inject(PurchaseAgreements) private readonly purchases:PurchaseAgreements){}
  @Get('offer-catalog') catalog(@Req() req:Request,@Param('storeId') storeId:string){return this.purchases.catalog(merchantToken(req),uuid.parse(storeId));}
  @Get('purchases') list(@Req() req:Request,@Param('storeId') storeId:string){return this.purchases.listPurchases(merchantToken(req),uuid.parse(storeId));}
  @Post('purchases') @HttpCode(200) create(@Req() req:Request,@Param('storeId') storeId:string,@Body() body:unknown){return this.purchases.createPurchase(merchantToken(req),uuid.parse(storeId),createPurchaseInput.parse(body));}
  @Get('purchases/:id') detail(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string){return this.purchases.getPurchase(merchantToken(req),uuid.parse(storeId),uuid.parse(id));}
  @Post('purchases/:id/offline-confirmation') @HttpCode(200) confirm(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown){return this.purchases.confirmOffline(merchantToken(req),uuid.parse(storeId),uuid.parse(id),confirmOfflinePurchaseInput.parse(body));}
}
@Controller('api/customer/stores/:storeId/purchases')
class CustomerPurchasesController {
  constructor(@Inject(PurchaseAgreements) private readonly purchases:PurchaseAgreements){}
  @Get() list(@Req() req:Request,@Param('storeId') storeId:string){return this.purchases.listCustomer(merchantToken(req),uuid.parse(storeId));}
  @Get(':id') detail(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string){return this.purchases.getCustomerPurchase(merchantToken(req),uuid.parse(storeId),uuid.parse(id));}
  @Post(':id/confirmation') @HttpCode(200) confirm(@Req() req:Request,@Param('storeId') storeId:string,@Param('id') id:string,@Body() body:unknown){return this.purchases.confirmCustomer(merchantToken(req),uuid.parse(storeId),uuid.parse(id),confirmPurchaseInput.parse(body));}
}

@ApiTags('T10 现金充值')
@Controller('api/merchant/owner/stores/:storeId')
class OwnerTopupsController {
 constructor(@Inject(CashTopups) private readonly topups:CashTopups,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('prepay-reservations') list(@Req() r:Request,@Param('storeId') s:string){return this.topups.list(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get('prepay-reservations/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.topups.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Post('purchases/:id/prepay-reservation') @HttpCode(200) reserve(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.topups.reserve(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),reservePrepayInput.parse(b),true);}
 @Post('prepay-reservations/:id/cash-receipt') @HttpCode(200) receive(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.topups.receive(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),receiveTopupInput.parse(b),true);}
 @Post('prepay-reservations/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.topups.cancel(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),cancelPrepayInput.parse(b),true);}
 @Get('members/:id/benefits') benefits(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.topups.memberBenefits(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
}
@ApiTags('T10 现场现金充值')
@Controller('api/merchant/stores/:storeId')
class MerchantTopupsController {
 constructor(@Inject(CashTopups) private readonly topups:CashTopups){}
 @Get('prepay-reservations') list(@Req() r:Request,@Param('storeId') s:string){return this.topups.list(merchantToken(r),uuid.parse(s));}
 @Get('prepay-reservations/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.topups.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post('purchases/:id/prepay-reservation') @HttpCode(200) reserve(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.topups.reserve(merchantToken(r),uuid.parse(s),uuid.parse(id),reservePrepayInput.parse(b));}
 @Post('prepay-reservations/:id/cash-receipt') @HttpCode(200) receive(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.topups.receive(merchantToken(r),uuid.parse(s),uuid.parse(id),receiveTopupInput.parse(b));}
 @Post('prepay-reservations/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.topups.cancel(merchantToken(r),uuid.parse(s),uuid.parse(id),cancelPrepayInput.parse(b));}
 @Get('members/:id/benefits') benefits(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.topups.memberBenefits(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}
@Controller('api/customer/stores/:storeId/benefits')
class CustomerBenefitsController {
 constructor(@Inject(CashTopups) private readonly topups:CashTopups){}
 @Get() async benefits(@Req() r:Request,@Param('storeId') s:string){return {benefits:await this.topups.customerBenefits(merchantToken(r),uuid.parse(s))};}
 @Get('receipts/:id') receipt(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.topups.customerGet(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}

@ApiTags('T11 储值消费')
@Controller('api/merchant/stores/:storeId')
class MerchantStoredValueController {
 constructor(@Inject(StoredValueConsumption) private readonly value:StoredValueConsumption){}
 @Post('orders/:id/stored-value-plans') @HttpCode(200) prepare(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.value.prepare(merchantToken(r),uuid.parse(s),uuid.parse(id),prepareStoredValueInput.parse(b));}
 @Post('stored-value-plans/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.value.cancel(merchantToken(r),uuid.parse(s),uuid.parse(id),cancelStoredValueInput.parse(b));}
 @Get('stored-value-plans') list(@Req() r:Request,@Param('storeId') s:string){return this.value.list(merchantToken(r),uuid.parse(s));}
 @Get('stored-value-plans/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.value.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}
@Controller('api/merchant/owner/stores/:storeId/stored-value-plans')
class OwnerStoredValueController {
 constructor(@Inject(StoredValueConsumption) private readonly value:StoredValueConsumption,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string){return this.value.list(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.value.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
}
@Controller('api/customer/stores/:storeId/stored-value')
class CustomerStoredValueController {
 constructor(@Inject(StoredValueConsumption) private readonly value:StoredValueConsumption){}
 @Post('lookup') @HttpCode(200) lookup(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.value.lookup(merchantToken(r),uuid.parse(s),lookupStoredValueInput.parse(b));}
 @Post('plans/:id/confirmation') @HttpCode(200) confirm(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.value.confirm(merchantToken(r),uuid.parse(s),uuid.parse(id),confirmStoredValueInput.parse(b));}
 @Get('receipts') history(@Req() r:Request,@Param('storeId') s:string){return this.value.customerHistory(merchantToken(r),uuid.parse(s));}
 @Get('receipts/:id') receipt(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.value.customerReceipt(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}

@ApiTags('T12 次卡核销')
@Controller('api/merchant/stores/:storeId')
class MerchantPunchCardsController {
 constructor(@Inject(PunchCards) private readonly cards:PunchCards){}
 @Post('orders/:id/punch-card-plans') @HttpCode(200) prepare(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cards.prepare(merchantToken(r),uuid.parse(s),uuid.parse(id),preparePunchCardInput.parse(b));}
 @Get('members/:id/punch-cards') list(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cards.listCards(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Get('punch-cards/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cards.getCard(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}
@ApiTags('T12 次卡管理')
@Controller('api/merchant/owner/stores/:storeId')
class OwnerPunchCardsController {
 constructor(@Inject(PunchCards) private readonly cards:PunchCards,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('punch-cards') list(@Req() r:Request,@Param('storeId') s:string){return this.cards.listCards(ownerToken(r,this.options),uuid.parse(s),undefined,true);}
 @Get('punch-cards/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cards.getCard(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Get('punch-card-plans') plans(@Req() r:Request,@Param('storeId') s:string){return this.cards.listPlans(ownerToken(r,this.options),uuid.parse(s));}
 @Get('punch-card-plans/:id') plan(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cards.getPlan(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Post('punch-card-plans/:id/offline-confirmation') @HttpCode(200) offline(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cards.confirmOffline(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),confirmPunchCardOfflineInput.parse(b));}
 @Post('punch-card-plans/:id/reversal') @HttpCode(200) reverse(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cards.reverse(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),reversePunchCardInput.parse(b));}
}

@Controller('api/merchant/owner/stores/:storeId')
class OwnerBenefitRefundsController {
 constructor(@Inject(BenefitRefunds) private readonly refunds:BenefitRefunds,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('benefit-refunds') list(@Req() r:Request,@Param('storeId') s:string){return this.refunds.list(ownerToken(r,this.options),uuid.parse(s));}
 @Get('benefit-refunds/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.refunds.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Post('benefit-receipts/:id/refunds') @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.create(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),createBenefitRefundInput.parse(b));}
 @Post('benefit-refunds/:id/completion') @HttpCode(200) complete(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.complete(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),completeBenefitRefundInput.parse(b));}
 @Post('benefit-refunds/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.cancel(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),cancelBenefitRefundInput.parse(b));}
}
@Controller('api/customer/stores/:storeId/benefit-refunds')
class CustomerBenefitRefundsController {
 constructor(@Inject(BenefitRefunds) private readonly refunds:BenefitRefunds){}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.refunds.customerGet(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}
@Controller('api/merchant/owner/stores/:storeId')
class OwnerCardReturnsController {
 constructor(@Inject(CardReturns) private readonly returns:CardReturns,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('card-return-targets/:id') target(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.returns.target(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Get('card-returns') list(@Req() r:Request,@Param('storeId') s:string){return this.returns.list(ownerToken(r,this.options),uuid.parse(s));}
 @Get('card-returns/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.returns.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Post('benefit-lots/:id/card-returns') @HttpCode(200) record(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.returns.record(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),recordCardReturnInput.parse(b));}
 @Post('card-returns/:id/processing') @HttpCode(200) start(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.returns.start(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),startCardReturnInput.parse(b));}
 @Post('card-returns/:id/review') @HttpCode(200) review(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.returns.review(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),reviewCardReturnInput.parse(b));}
 @Post('card-returns/:id/completion') @HttpCode(200) complete(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.returns.complete(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),completeCardReturnInput.parse(b));}
}
@Controller('api/customer/stores/:storeId')
class CustomerCardReturnsController {
 constructor(@Inject(CardReturns) private readonly returns:CardReturns){}
 @Get('card-returns') list(@Req() r:Request,@Param('storeId') s:string){return this.returns.list(merchantToken(r),uuid.parse(s),false);}
 @Get('card-returns/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.returns.get(merchantToken(r),uuid.parse(s),uuid.parse(id),false);}
 @Post('benefit-lots/:id/card-returns') @HttpCode(200) request(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.returns.request(merchantToken(r),uuid.parse(s),uuid.parse(id),requestCardReturnInput.parse(b));}
 @Post('card-returns/:id/review') @HttpCode(200) review(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.returns.review(merchantToken(r),uuid.parse(s),uuid.parse(id),reviewCardReturnInput.parse(b),false);}
}
@Controller('api/platform/stores/:storeId')
class PlatformPaymentsController {
 constructor(@Inject(Payments) private readonly payments:Payments){}
 @Get('payment-capabilities') capabilities(@Req() r:Request,@Param('storeId') s:string){return this.payments.capabilities(platformToken(r),uuid.parse(s),true);}
 @Post('payment-capabilities') @HttpCode(200) configure(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.payments.configure(platformToken(r),uuid.parse(s),configurePaymentInput.parse(b));}
 @Get('payments') list(@Req() r:Request,@Param('storeId') s:string){return this.payments.list(platformToken(r),uuid.parse(s),true);}
 @Post('payments/:id/simulation-events') @HttpCode(200) simulate(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.payments.simulate(platformToken(r),uuid.parse(s),uuid.parse(id),simulationEventInput.parse(b));}
}
@Controller('api/merchant/stores/:storeId')
class MerchantPaymentsController {
 constructor(@Inject(Payments) private readonly payments:Payments){}
 @Post('purchases/:id/payments') @HttpCode(200) purchase(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.payments.createPurchase(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('prepay-reservations/:id/channel-cancellation') @HttpCode(200) cancelPurchase(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.payments.cancelPurchase(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Get('payment-capabilities') capabilities(@Req() r:Request,@Param('storeId') s:string){return this.payments.capabilities(merchantToken(r),uuid.parse(s));}
 @Get('payments') list(@Req() r:Request,@Param('storeId') s:string){return this.payments.list(merchantToken(r),uuid.parse(s));}
 @Get('payments/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.payments.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post('orders/:id/payments') @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.payments.create(merchantToken(r),uuid.parse(s),uuid.parse(id),createPaymentInput.parse(b));}
 @Post('payments/:id/:op') @HttpCode(200) command(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('op') op:string,@Body() b:unknown){return this.payments.command(merchantToken(r),uuid.parse(s),uuid.parse(id),z.enum(['query','close']).parse(op),paymentCommandInput.parse(b).requestId);}
}
@Controller('api/merchant/owner/stores/:storeId')
class OwnerPaymentsController {
 constructor(@Inject(Payments) private readonly payments:Payments,@Inject(OPTIONS) private readonly options:ApplicationOptions,@Inject(ServiceOrders) private readonly orders:ServiceOrders){}
 @Get('prepay-operating-state') operating(@Req() r:Request,@Param('storeId') s:string){return this.payments.operatingState(ownerToken(r,this.options),uuid.parse(s),true);}
 @Post('prepay-operating-state') @HttpCode(200) configureOperating(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.configureOperating(ownerToken(r,this.options),uuid.parse(s),b);}
 @Post('purchases/:id/payments') @HttpCode(200) purchase(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.createPurchase(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('prepay-reservations/:id/channel-cancellation') @HttpCode(200) cancelPurchase(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.cancelPurchase(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Get('orders') ordersList(@Req() r:Request,@Param('storeId') s:string){return this.orders.listOrders(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get('orders/:id') order(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.orders.getOrder(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Get('payment-capabilities') capabilities(@Req() r:Request,@Param('storeId') s:string){return this.payments.capabilities(ownerToken(r,this.options),uuid.parse(s),false,true);}
 @Get('payments') list(@Req() r:Request,@Param('storeId') s:string){return this.payments.list(ownerToken(r,this.options),uuid.parse(s),false,true);}
 @Get('payments/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.payments.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Post('orders/:id/payments') @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.create(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),createPaymentInput.parse(b),true);}
 @Post('payments/:id/:op') @HttpCode(200) command(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('op') op:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.command(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),z.enum(['query','close']).parse(op),paymentCommandInput.parse(b).requestId,true);}
}
@Controller('api/merchant/stores/:storeId')
class MerchantPaymentResolutionsController {
 constructor(@Inject(PaymentResolutions) private readonly resolutions:PaymentResolutions){}
 @Get('payment-worklist') list(@Req() r:Request,@Param('storeId') s:string){return this.resolutions.list(merchantToken(r),uuid.parse(s));}
 @Get('payment-worklist/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.resolutions.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post('orders/:id/abandonment') @HttpCode(200) abandon(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.resolutions.abandonDraft(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('payment-resolutions/:id') @HttpCode(200) resolve(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.resolutions.resolve(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('payment-funds/:id/handling') @HttpCode(200) handle(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.resolutions.recordCase(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@Controller('api/merchant/owner/stores/:storeId')
class OwnerPaymentResolutionsController {
 constructor(@Inject(PaymentResolutions) private readonly resolutions:PaymentResolutions,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('payment-worklist') list(@Req() r:Request,@Param('storeId') s:string){return this.resolutions.list(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get('payment-worklist/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.resolutions.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Post('orders/:id/abandonment') @HttpCode(200) abandon(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.resolutions.abandonDraft(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('payment-resolutions/:id') @HttpCode(200) resolve(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.resolutions.resolve(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('payment-funds/:id/handling') @HttpCode(200) handle(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.resolutions.recordCase(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
}
@Controller('api/merchant/stores/:storeId')
class MerchantMixedController {
 constructor(@Inject(MixedSettlements) private readonly mixed:MixedSettlements,@Inject(Payments) private readonly payments:Payments){}
 @Get('mixed-settlements') list(@Req() r:Request,@Param('storeId') s:string){return this.mixed.list(merchantToken(r),uuid.parse(s));}
 @Get('mixed-settlements/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.mixed.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post('orders/:id/mixed-settlements') @HttpCode(200) prepare(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.mixed.prepare(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('mixed-settlements/:id/receipt') @HttpCode(200) receive(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.mixed.receive(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('mixed-settlements/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.mixed.cancel(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('mixed-settlements/:id/query') @HttpCode(200) query(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.mixed.query(merchantToken(r),uuid.parse(s),uuid.parse(id),paymentCommandInput.parse(b).requestId);}
 @Post('mixed-settlements/:id/payments') @HttpCode(200) pay(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.payments.createMixed(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@Controller('api/merchant/owner/stores/:storeId')
class OwnerMixedController {
 constructor(@Inject(MixedSettlements) private readonly mixed:MixedSettlements,@Inject(Payments) private readonly payments:Payments,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('mixed-settlements') list(@Req() r:Request,@Param('storeId') s:string){return this.mixed.list(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get('mixed-settlements/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.mixed.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),true);}
 @Post('orders/:id/mixed-settlements') @HttpCode(200) prepare(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.mixed.prepare(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('mixed-settlements/:id/receipt') @HttpCode(200) receive(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.mixed.receive(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('mixed-settlements/:id/cancellation') @HttpCode(200) cancel(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.mixed.cancel(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
 @Post('mixed-settlements/:id/query') @HttpCode(200) query(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.mixed.query(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),paymentCommandInput.parse(b).requestId,true);}
 @Post('mixed-settlements/:id/payments') @HttpCode(200) pay(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.payments.createMixed(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
}
@Controller('api/customer/stores/:storeId/mixed-settlements')
class CustomerMixedController {
 constructor(@Inject(MixedSettlements) private readonly mixed:MixedSettlements){}
 @Post('lookup') @HttpCode(200) lookup(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.mixed.lookup(merchantToken(r),uuid.parse(s),b);}
 @Get() list(@Req() r:Request,@Param('storeId') s:string){return this.mixed.customerList(merchantToken(r),uuid.parse(s));}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.mixed.customerGet(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post(':id/confirmation') @HttpCode(200) confirm(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.mixed.confirm(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@Controller('api/merchant/owner/stores/:storeId')
class OwnerChannelRefundsController {
 constructor(@Inject(ChannelRefunds) private readonly refunds:ChannelRefunds,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('channel-refund-target/:kind/:id') target(@Req() r:Request,@Param('storeId') s:string,@Param('kind') k:string,@Param('id') id:string){return this.refunds.target(ownerToken(r,this.options),uuid.parse(s),z.enum(['service','fund','card']).parse(k),uuid.parse(id));}
 @Get('channel-refunds') list(@Req() r:Request,@Param('storeId') s:string){return this.refunds.list(ownerToken(r,this.options),uuid.parse(s));}
 @Get('channel-refunds/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.refunds.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Post('channel-refunds') @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.create(ownerToken(r,this.options),uuid.parse(s),b);}
 @Post('channel-refunds/:id/command') @HttpCode(200) command(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.command(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
 @Post('channel-refund-items/:id/note') @HttpCode(200) note(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.note(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
 @Post('channel-refund-items/:id/manual-payment') @HttpCode(200) manual(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.note(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,true);}
}
@Controller('api/merchant/stores/:storeId')
class MerchantChannelRefundsController {
 constructor(@Inject(ChannelRefunds) private readonly refunds:ChannelRefunds){}
 @Get('channel-refund-target/:kind/:id') target(@Req() r:Request,@Param('storeId') s:string,@Param('kind') k:string,@Param('id') id:string){return this.refunds.target(merchantToken(r),uuid.parse(s),z.enum(['service','fund','card']).parse(k),uuid.parse(id));}
 @Get('channel-refunds') list(@Req() r:Request,@Param('storeId') s:string){return this.refunds.list(merchantToken(r),uuid.parse(s));}
 @Get('channel-refunds/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.refunds.get(merchantToken(r),uuid.parse(s),uuid.parse(id));}
 @Post('channel-refunds') @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.refunds.create(merchantToken(r),uuid.parse(s),b);}
 @Post('channel-refunds/:id/command') @HttpCode(200) command(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.refunds.command(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('channel-refund-items/:id/note') @HttpCode(200) note(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.refunds.note(merchantToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('channel-refund-items/:id/manual-payment') @HttpCode(200) manual(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.refunds.note(merchantToken(r),uuid.parse(s),uuid.parse(id),b,true);}
}
@Controller('api/customer/stores/:storeId')
class CustomerChannelRefundsController {
 constructor(@Inject(ChannelRefunds) private readonly refunds:ChannelRefunds){}
 @Get('channel-refunds') list(@Req() r:Request,@Param('storeId') s:string){return this.refunds.customerList(merchantToken(r),uuid.parse(s));}
 @Get('channel-refunds/:id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.refunds.customerList(merchantToken(r),uuid.parse(s),uuid.parse(id));}
}
@Controller('api/payments')
class RefundCallbacksController {
 constructor(@Inject(ChannelRefunds) private readonly refunds:ChannelRefunds){}
 @Post('wechat/refund-callback') @HttpCode(204) async callback(@Req() r:Request & {rawBody?:Buffer}){const headers=new Headers();for(const key of ['wechatpay-serial','wechatpay-timestamp','wechatpay-nonce','wechatpay-signature'])if(typeof r.headers[key]==='string')headers.set(key,r.headers[key]);await this.refunds.wechatCallback(r.rawBody||Buffer.alloc(0),headers);}
}
@Controller('api/payments')
class PaymentCallbacksController {
 constructor(@Inject(Payments) private readonly payments:Payments){}
 @Post('alipay/callback') async alipay(@Req() r:Request,@Res() res:Response) {try {if(!r.is('application/x-www-form-urlencoded')||!Buffer.isBuffer(r.body))return res.status(400).type('text/plain').send('failure');await this.payments.alipayCallback(r.body);return res.status(200).type('text/plain').send('success');}catch(e){return res.status(e instanceof BusinessError?e.status:500).type('text/plain').send('failure');}}
 @Post('simulation/callback') @HttpCode(200) callback(@Req() r:Request & {rawBody?:Buffer}) {return this.payments.callback(r.rawBody||Buffer.alloc(0),String(r.headers['x-simulation-signature']||''));}
 @Post('wechat/callback') @HttpCode(204) async wechat(@Req() r:Request & {rawBody?:Buffer}) {const headers=new Headers();for(const key of ['wechatpay-serial','wechatpay-timestamp','wechatpay-nonce','wechatpay-signature'])if(typeof r.headers[key]==='string')headers.set(key,r.headers[key]);await this.payments.wechatCallback(r.rawBody||Buffer.alloc(0),headers);}
}
@Controller('api/customer/service-payments')
class CustomerServicePaymentsController {
 constructor(@Inject(Payments) private readonly payments:Payments){}
 @Post('lookup') @HttpCode(200) lookup(@Req() r:Request,@Body() b:unknown){return this.payments.customerLookup(merchantToken(r),customerPaymentInput.parse(b).paymentCode);}
 @Post('query') @HttpCode(200) query(@Req() r:Request,@Body() b:unknown){return this.payments.customerQuery(merchantToken(r),customerPaymentInput.parse(b).paymentCode);}
 @Post('start') @HttpCode(200) start(@Req() r:Request,@Body() b:unknown){return this.payments.customerStart(merchantToken(r),startCustomerPaymentInput.parse(b));}
}
@ApiTags('T22 老会员期初导入')
@Controller('api/merchant/owner/stores/:storeId/member-imports')
class OwnerMemberImportsController {
 constructor(@Inject(MemberImports) private readonly imports:MemberImports,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() req:Request,@Param('storeId') s:string){return this.imports.list(ownerToken(req,this.options),uuid.parse(s));}
 @Get('grants') grants(@Req() req:Request,@Param('storeId') s:string){return this.imports.grants(ownerToken(req,this.options),uuid.parse(s));}
 @Post('grants') @HttpCode(200) grant(@Req() req:Request,@Param('storeId') s:string){assertOwnerRequest(req,this.options,true);return this.imports.grant(ownerToken(req,this.options),uuid.parse(s));}
 @Post('grants/:id/revoke') @HttpCode(200) revoke(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string){assertOwnerRequest(req,this.options,true);return this.imports.revoke(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id));}
 @Post('uploads') @HttpCode(200) upload(@Req() req:Request,@Param('storeId') s:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.imports.upload(ownerToken(req,this.options),uuid.parse(s),importUploadInput.parse(body));}
 @Get('refund-reviews') refundReviews(@Req() req:Request,@Param('storeId') s:string){return this.imports.refundReviews(ownerToken(req,this.options),uuid.parse(s));}
 @Post('refund-reviews') @HttpCode(200) refundRequest(@Req() req:Request,@Param('storeId') s:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.imports.requestRefundReview(ownerToken(req,this.options),uuid.parse(s),body);}
 @Post('refund-reviews/:id/notes') @HttpCode(200) refundNote(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.imports.noteRefundReview(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id),body);}
 @Get(':id') get(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string){return this.imports.get(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id));}
 @Get(':id/source') source(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string){return this.imports.source(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id));}
 @Post(':id/review') @HttpCode(200) review(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.imports.review(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id),importReviewInput.parse(body));}
 @Post(':id/confirmation') @HttpCode(200) confirm(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() body:unknown){assertOwnerRequest(req,this.options,true);return this.imports.confirm(ownerToken(req,this.options),uuid.parse(s),uuid.parse(id),importConfirmInput.parse(body));}
}
@Controller('api/customer/stores/:storeId/opening-refund-reviews')
class CustomerOpeningRefundController{
 constructor(@Inject(MemberImports) private readonly imports:MemberImports){}
 @Get() list(@Req() req:Request,@Param('storeId') s:string){return this.imports.refundReviews(merchantToken(req),uuid.parse(s),true);}
 @Post() @HttpCode(200) request(@Req() req:Request,@Param('storeId') s:string,@Body() body:unknown){return this.imports.requestRefundReview(merchantToken(req),uuid.parse(s),body,true);}
}
@ApiTags('T22 平台协助上传')
@Controller('api/platform/stores/:storeId/member-imports')
class PlatformMemberImportsController {
 constructor(@Inject(MemberImports) private readonly imports:MemberImports){}
 @Post('uploads') @HttpCode(200) upload(@Req() req:Request,@Param('storeId') s:string,@Body() body:unknown){return this.imports.upload(platformToken(req),uuid.parse(s),importUploadInput.parse(body),true);}
 @Post(':id/preview') @HttpCode(200) preview(@Req() req:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() body:unknown){const b=z.object({grantCode:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict().parse(body);return this.imports.get(platformToken(req),uuid.parse(s),uuid.parse(id),b.grantCode);}
}

@ApiTags('T23 分渠道日结核对')
@Controller('api/merchant/owner/stores/:storeId/reconciliation')
class OwnerReconciliationController {
 constructor(@Inject(Reconciliation) private readonly daily:Reconciliation,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get('bills/:id/source') source(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.daily.source(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id));}
 @Get(':day') report(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string){return this.daily.report(ownerToken(r,this.options),uuid.parse(s),day);}
 @Get(':day/versions/:id') version(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Param('id') id:string){return this.daily.version(ownerToken(r,this.options),uuid.parse(s),day,uuid.parse(id));}
 @Post(':day/bills') @HttpCode(200) collect(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.daily.collect(ownerToken(r,this.options),uuid.parse(s),day,b);}
 @Post(':day/uploads') @HttpCode(200) upload(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.daily.collect(ownerToken(r,this.options),uuid.parse(s),day,b,true);}
 @Post(':day/manual') @HttpCode(200) manual(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.daily.record(ownerToken(r,this.options),uuid.parse(s),day,'manual',b);}
 @Post(':day/reviews') @HttpCode(200) review(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.daily.record(ownerToken(r,this.options),uuid.parse(s),day,'review',b);}
 @Post(':day/notes') @HttpCode(200) note(@Req() r:Request,@Param('storeId') s:string,@Param('day') day:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.daily.record(ownerToken(r,this.options),uuid.parse(s),day,'note',b);}
}

@ApiTags('T24 平台软件订阅')
@Controller('api/platform')
class PlatformSubscriptionsController {
 constructor(@Inject(Subscriptions) private readonly subscriptions:Subscriptions){}
 @Get('subscription-accounts') accounts(@Req() r:Request){return this.subscriptions.listAccounts(platformToken(r));}
 @Post('subscription-accounts') @HttpCode(200) account(@Req() r:Request,@Body() b:unknown){return this.subscriptions.publishAccount(platformToken(r),b);}
 @Get('stores/:storeId/subscription') get(@Req() r:Request,@Param('storeId') s:string){return this.subscriptions.get(platformToken(r),uuid.parse(s));}
 @Post('stores/:storeId/subscription/trial') @HttpCode(200) trial(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.subscriptions.startTrial(platformToken(r),uuid.parse(s),b);}
 @Post('stores/:storeId/subscription/payment-preview') @HttpCode(200) preview(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.subscriptions.previewPayment(platformToken(r),uuid.parse(s),b);}
 @Post('stores/:storeId/subscription/payments') @HttpCode(200) payment(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.subscriptions.receive(platformToken(r),uuid.parse(s),b);}
 @Post('stores/:storeId/subscription/free-periods') @HttpCode(200) free(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.subscriptions.grantFree(platformToken(r),uuid.parse(s),b);}
 @Post('stores/:storeId/subscription/reminders/:id/acknowledgement') @HttpCode(200) ack(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.subscriptions.acknowledge(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post('stores/:storeId/subscription/invoices/:id/status') @HttpCode(200) status(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.subscriptions.invoiceStatus(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@ApiTags('T24 店主软件订阅与发票')
@Controller('api/merchant/owner/stores/:storeId/subscription')
class OwnerSubscriptionsController {
 constructor(@Inject(Subscriptions) private readonly subscriptions:Subscriptions,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.subscriptions.get(ownerToken(r,this.options),uuid.parse(s),true);}
 @Post('invoices') @HttpCode(200) invoice(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.subscriptions.requestInvoice(ownerToken(r,this.options),uuid.parse(s),b);}
 @Post('invoices/:id/revision') @HttpCode(200) revise(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.subscriptions.reviseInvoice(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
}

@ApiTags('T25 经营与履约模式')
@Controller('api/platform/stores/:storeId/operation')
class PlatformOperationController {
 constructor(@Inject(StoreOperations) private readonly operations:StoreOperations){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.operations.get(platformToken(r),uuid.parse(s),true);}
 @Post() @HttpCode(200) record(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.operations.record(platformToken(r),uuid.parse(s),b,true);}
}
@ApiTags('T25 经营与履约模式')
@Controller('api/merchant/stores/:storeId/operation')
class MerchantOperationController {
 constructor(@Inject(StoreOperations) private readonly operations:StoreOperations){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.operations.get(merchantToken(r),uuid.parse(s));}
}
@ApiTags('T25 经营与履约模式')
@Controller('api/merchant/owner/stores/:storeId/operation')
class OwnerOperationController {
 constructor(@Inject(StoreOperations) private readonly operations:StoreOperations,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.operations.get(ownerToken(r,this.options),uuid.parse(s),false,true);}
 @Post() @HttpCode(200) record(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.operations.record(ownerToken(r,this.options),uuid.parse(s),b);}
 @Post('financial-export') @HttpCode(200) export(@Req() r:Request,@Param('storeId') s:string){assertOwnerRequest(r,this.options,true);return this.operations.export(ownerToken(r,this.options),uuid.parse(s));}
}
@ApiTags('T25 门店经营提示')
@Controller('api/customer/stores/:storeId/operation-notice')
class CustomerOperationController {
 constructor(@Inject(StoreOperations) private readonly operations:StoreOperations){}
 @Get() notice(@Req() r:Request,@Param('storeId') s:string){return this.operations.notice(merchantToken(r),uuid.parse(s));}
}

@ApiTags('T26 软件年费退款')
@Controller('api/platform/stores/:storeId/subscription-refunds')
class PlatformSoftwareRefundController{
 constructor(@Inject(SubscriptionRefunds) private readonly refunds:SubscriptionRefunds){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.refunds.get(platformToken(r),uuid.parse(s));}
 @Get('quote') quote(@Req() r:Request,@Param('storeId') s:string){return this.refunds.quote(platformToken(r),uuid.parse(s));}
 @Post(':id/events') @HttpCode(200) note(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.refunds.note(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
 @Post(':id/payment') @HttpCode(200) pay(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.refunds.recordPayment(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@ApiTags('T26 软件年费退款')
@Controller('api/merchant/owner/stores/:storeId/subscription-refunds')
class OwnerSoftwareRefundController{
 constructor(@Inject(SubscriptionRefunds) private readonly refunds:SubscriptionRefunds,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.refunds.get(ownerToken(r,this.options),uuid.parse(s),true);}
 @Get('quote') quote(@Req() r:Request,@Param('storeId') s:string){return this.refunds.quote(ownerToken(r,this.options),uuid.parse(s),true);}
 @Post() @HttpCode(200) request(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.refunds.request(ownerToken(r,this.options),uuid.parse(s),b);}
}

@ApiTags('T27 投诉退款与错账案件')
@Controller('api/merchant/owner/stores/:storeId/operation-cases')
class OwnerOperationCases{
 constructor(@Inject(OperationCases) private readonly cases:OperationCases,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.cases.list(ownerToken(r,this.options),uuid.parse(s),'owner',Number(offset||0));}
 @Post() @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.create(ownerToken(r,this.options),uuid.parse(s),b,'owner');}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cases.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),'owner');}
 @Post(':id/events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.event(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/files') @HttpCode(200) upload(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.upload(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Get(':id/files/:fileId') download(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('fileId') file:string){return this.cases.download(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),uuid.parse(file),'owner');}
 @Post(':id/source') @HttpCode(200) link(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.link(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/compensations') @HttpCode(200) compensation(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.compensation(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/correction') @HttpCode(200) correction(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.cases.correction(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
}

@ApiTags('T27 投诉退款与错账案件')
@Controller('api/customer/stores/:storeId/operation-cases')
class CustomerOperationCases{
 constructor(@Inject(OperationCases) private readonly cases:OperationCases,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.cases.list(merchantToken(r),uuid.parse(s),'customer',Number(offset||0));}
 @Post() @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.cases.create(merchantToken(r),uuid.parse(s),b,'customer');}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cases.get(merchantToken(r),uuid.parse(s),uuid.parse(id),'customer');}
 @Post(':id/events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.event(merchantToken(r),uuid.parse(s),uuid.parse(id),b,'customer');}
 @Post(':id/files') @HttpCode(200) upload(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.upload(merchantToken(r),uuid.parse(s),uuid.parse(id),b,'customer');}
 @Get(':id/files/:fileId') download(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('fileId') file:string){return this.cases.download(merchantToken(r),uuid.parse(s),uuid.parse(id),uuid.parse(file),'customer');}
}

@ApiTags('T27 投诉退款与错账案件')
@Controller('api/platform/stores/:storeId/operation-cases')
class PlatformOperationCases{
 constructor(@Inject(OperationCases) private readonly cases:OperationCases,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.cases.list(platformToken(r),uuid.parse(s),'platform',Number(offset||0));}
 @Post() @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.cases.create(platformToken(r),uuid.parse(s),b,'platform');}
 @Get(':id') get(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.cases.get(platformToken(r),uuid.parse(s),uuid.parse(id),'platform');}
 @Post(':id/events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.event(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/files') @HttpCode(200) upload(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.upload(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Get(':id/files/:fileId') download(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('fileId') file:string){return this.cases.download(platformToken(r),uuid.parse(s),uuid.parse(id),uuid.parse(file),'platform');}
 @Post(':id/source') @HttpCode(200) link(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.link(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/compensations') @HttpCode(200) compensation(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.compensation(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/assignment') @HttpCode(200) assign(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.cases.assign(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
}

@ApiTags('T27 平台案件队列与工作日历')
@Controller('api/platform/operation-cases')
class PlatformOperationCaseQueue{
 constructor(@Inject(OperationCases) private readonly cases:OperationCases){}
 @Get() list(@Req() r:Request,@Query('offset') offset?:string){return this.cases.list(platformToken(r),undefined,'platform',Number(offset||0));}
 @Post('calendar') @HttpCode(200) calendar(@Req() r:Request,@Body() b:unknown){return this.cases.publishCalendar(platformToken(r),b);}
}

@ApiTags('T28 完整权益转让')
@Controller('api/merchant/owner/stores/:storeId/benefit-transfers')
class OwnerTransfersController {
 constructor(@Inject(BenefitTransfers) private readonly transfers:BenefitTransfers,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.transfers.list(ownerToken(r,this.options),uuid.parse(s),'owner',Number(offset||0));}
 @Post('quote') @HttpCode(200) quote(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.transfers.quote(ownerToken(r,this.options),uuid.parse(s),b);}
 @Post() @HttpCode(200) complete(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.transfers.complete(ownerToken(r,this.options),uuid.parse(s),b);}
}
@ApiTags('T28 经营主体交接')
@Controller('api/merchant/owner/stores/:storeId/subject-handovers')
class OwnerSubjectHandoversController {
 constructor(@Inject(BenefitTransfers) private readonly transfers:BenefitTransfers,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.transfers.subjects(ownerToken(r,this.options),uuid.parse(s),'owner',Number(offset||0));}
}
@ApiTags('T28 经营主体交接')
@Controller('api/platform/stores/:storeId/subject-handovers')
class PlatformSubjectHandoversController {
 constructor(@Inject(BenefitTransfers) private readonly transfers:BenefitTransfers){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.transfers.subjects(platformToken(r),uuid.parse(s),'platform',Number(offset||0));}
 @Get('lots/:id') target(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string){return this.transfers.subjectTarget(platformToken(r),uuid.parse(s),uuid.parse(id));}
 @Post() @HttpCode(200) publish(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.transfers.publishSubject(platformToken(r),uuid.parse(s),b);}
 @Post('acceptances') @HttpCode(200) accept(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.transfers.acceptSubject(platformToken(r),uuid.parse(s),b);}
}
@ApiTags('T28 本人权益转让记录')
@Controller('api/customer/stores/:storeId/benefit-transfers')
class CustomerTransfersController {
 constructor(@Inject(BenefitTransfers) private readonly transfers:BenefitTransfers){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') offset?:string){return this.transfers.list(merchantToken(r),uuid.parse(s),'customer',Number(offset||0));}
 @Get('subject-acceptances') acceptances(@Req() r:Request,@Param('storeId') s:string){return this.transfers.customerSubjects(merchantToken(r),uuid.parse(s));}
}

@ApiTags('T29 停业与退出交接')
@Controller('api/merchant/owner/stores/:storeId/exits')
class OwnerExitController {
 constructor(@Inject(ExitHandovers) private readonly exits:ExitHandovers,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') o?:string){return this.exits.list(ownerToken(r,this.options),uuid.parse(s),'owner',Number(o||0));}
 @Get(':id') detail(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Query('offset') o?:string){return this.exits.get(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),'owner',Number(o||0));}
 @Post() @HttpCode(200) start(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.start(ownerToken(r,this.options),uuid.parse(s),b,'owner');}
 @Post(':id/events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.event(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/notices') @HttpCode(200) notice(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.notice(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/plans') @HttpCode(200) plan(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.plan(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Post(':id/grants') @HttpCode(200) grant(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.grant(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
 @Post(':id/revocations') @HttpCode(200) revoke(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.revoke(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b);}
 @Post(':id/exports') @HttpCode(200) export(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){assertOwnerRequest(r,this.options,true);return this.exits.export(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),b,'owner');}
 @Get(':id/exports/:job') download(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('job') job:string){return this.exits.download(ownerToken(r,this.options),uuid.parse(s),uuid.parse(id),uuid.parse(job),'owner');}
}
@ApiTags('T29 平台交接与分类保存')
@Controller('api/platform/stores/:storeId/exits')
class PlatformExitController {
 constructor(@Inject(ExitHandovers) private readonly exits:ExitHandovers){}
 @Get() list(@Req() r:Request,@Param('storeId') s:string,@Query('offset') o?:string){return this.exits.list(platformToken(r),uuid.parse(s),'platform',Number(o||0));}
 @Get(':id') detail(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Query('offset') o?:string){return this.exits.get(platformToken(r),uuid.parse(s),uuid.parse(id),'platform',Number(o||0));}
 @Post() @HttpCode(200) start(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.exits.start(platformToken(r),uuid.parse(s),b,'platform');}
 @Post('retention-policy') @HttpCode(200) policy(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.exits.policy(platformToken(r),uuid.parse(s),b);}
 @Post(':id/events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.exits.event(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/notices') @HttpCode(200) notice(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.exits.notice(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/plans') @HttpCode(200) plan(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.exits.plan(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Post(':id/exports') @HttpCode(200) export(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.exits.export(platformToken(r),uuid.parse(s),uuid.parse(id),b,'platform');}
 @Get(':id/exports/:job') download(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Param('job') job:string){return this.exits.download(platformToken(r),uuid.parse(s),uuid.parse(id),uuid.parse(job),'platform');}
 @Post(':id/retention') @HttpCode(200) retention(@Req() r:Request,@Param('storeId') s:string,@Param('id') id:string,@Body() b:unknown){return this.exits.redact(platformToken(r),uuid.parse(s),uuid.parse(id),b);}
}
@Controller('api/customer/stores/:storeId/exits')
class CustomerExitController {
 constructor(@Inject(ExitHandovers) private readonly exits:ExitHandovers){}
 @Get() notice(@Req() r:Request,@Param('storeId') s:string){return this.exits.customer(merchantToken(r),uuid.parse(s));}
}

@ApiTags('T31 首店准入与经营观察')
@Controller('api/platform/stores/:storeId/pilot')
class PlatformPilotController {
 constructor(@Inject(PilotPrograms) private readonly pilots:PilotPrograms){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.pilots.get(platformToken(r),uuid.parse(s),'platform');}
 @Post() @HttpCode(200) create(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.create(platformToken(r),uuid.parse(s),b);}
 @Post('evidence') @HttpCode(200) evidence(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.evidence(platformToken(r),uuid.parse(s),b,'platform');}
 @Post('reviews') @HttpCode(200) review(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.review(platformToken(r),uuid.parse(s),b);}
 @Post('actions') @HttpCode(200) action(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.action(platformToken(r),uuid.parse(s),b,'platform');}
 @Post('issues') @HttpCode(200) issue(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.issue(platformToken(r),uuid.parse(s),b,'platform');}
 @Post('issue-events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.issueEvent(platformToken(r),uuid.parse(s),b,'platform');}
 @Get('orders') orders(@Req() r:Request,@Param('storeId') s:string,@Query('day') d:string,@Query('offset') o?:string){return this.pilots.orders(platformToken(r),uuid.parse(s),z.iso.date().parse(d),'platform',Number(o||0));}
}
@ApiTags('T31 店主实际总数与独立操作核对')
@Controller('api/merchant/owner/stores/:storeId/pilot')
class OwnerPilotController {
 constructor(@Inject(PilotPrograms) private readonly pilots:PilotPrograms,@Inject(OPTIONS) private readonly options:ApplicationOptions){}
 @Get() get(@Req() r:Request,@Param('storeId') s:string){return this.pilots.get(ownerToken(r,this.options),uuid.parse(s),'owner');}
 private token(r:Request){assertOwnerRequest(r,this.options,true);return ownerToken(r,this.options);}
 @Post('evidence') @HttpCode(200) evidence(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.evidence(this.token(r),uuid.parse(s),b,'owner');}
 @Post('actions') @HttpCode(200) action(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.action(this.token(r),uuid.parse(s),b,'owner');}
 @Post('classifications') @HttpCode(200) classify(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.classify(this.token(r),uuid.parse(s),b);}
 @Post('days') @HttpCode(200) daily(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.daily(this.token(r),uuid.parse(s),b);}
 @Post('commercial') @HttpCode(200) commercial(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.commercial(this.token(r),uuid.parse(s),b);}
 @Post('issues') @HttpCode(200) issue(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.issue(this.token(r),uuid.parse(s),b,'owner');}
 @Post('issue-events') @HttpCode(200) event(@Req() r:Request,@Param('storeId') s:string,@Body() b:unknown){return this.pilots.issueEvent(this.token(r),uuid.parse(s),b,'owner');}
 @Get('orders') orders(@Req() r:Request,@Param('storeId') s:string,@Query('day') d:string,@Query('offset') o?:string){return this.pilots.orders(ownerToken(r,this.options),uuid.parse(s),z.iso.date().parse(d),'owner',Number(o||0));}
}

export async function createApplication(options: ApplicationOptions) {
  if(options.simulationEnabled) assertSimulationEnabled(true);
  if (options.mode === 'wechat' && (!options.wechatAppId || !options.wechatSecret)) throw new Error('真实微信登录需要商家端AppID和AppSecret');
  const wechat = options.mode === 'development' ? new DevelopmentWechatLogin() : new RealWechatLogin(options.wechatAppId!, options.wechatSecret!);
  if (options.customerAppId && options.customerAppId === options.wechatAppId) throw new Error('顾客与商家必须使用独立微信AppID');
  const customerWechat = options.mode === 'development' ? new DevelopmentWechatLogin('customer')
    : options.customerAppId && options.customerSecret ? new RealWechatLogin(options.customerAppId, options.customerSecret) : undefined;
  const onboarding = new Onboarding({ db: options.db, encryptionKey: options.encryptionKey, wechat, customerWechat, now: options.now });
  const payments=new Payments({db:options.db,onboarding,encryptionKey:options.encryptionKey,simulationEnabled:options.simulationEnabled,now:options.now,wechat:options.wechatPay,alipay:options.alipay});
  @Module({ controllers: [PlatformPilotController,OwnerPilotController,OwnerExitController,PlatformExitController,CustomerExitController,OwnerTransfersController,OwnerSubjectHandoversController,PlatformSubjectHandoversController,CustomerTransfersController,OwnerOperationCases,CustomerOperationCases,PlatformOperationCases,PlatformOperationCaseQueue,PlatformSoftwareRefundController,OwnerSoftwareRefundController,PlatformOperationController,MerchantOperationController,OwnerOperationController,CustomerOperationController,PlatformSubscriptionsController,OwnerSubscriptionsController,OwnerReconciliationController,CustomerOpeningRefundController,OwnerMemberImportsController,PlatformMemberImportsController,OwnerChannelRefundsController,MerchantChannelRefundsController,CustomerChannelRefundsController,RefundCallbacksController,MerchantPaymentResolutionsController,OwnerPaymentResolutionsController,MerchantMixedController,OwnerMixedController,CustomerMixedController,CustomerServicePaymentsController,PlatformPaymentsController,MerchantPaymentsController,OwnerPaymentsController,PaymentCallbacksController,OnboardingController, OwnerController, StaffController, SupportController, ServiceOrdersController, CashController, OrderAdjustmentsController, CashRefundRequestController, OwnerCashRefundController, MerchantMembersController, OwnerMembersController, CustomerMembersController, CustomerRecoveriesController, OwnerRecoveriesController, RecoveryFieldNotesController,OwnerPurchasesController,MerchantPurchasesController,CustomerPurchasesController,OwnerTopupsController,MerchantTopupsController,CustomerBenefitsController,MerchantStoredValueController,OwnerStoredValueController,CustomerStoredValueController,MerchantPunchCardsController,OwnerPunchCardsController,OwnerBenefitRefundsController,CustomerBenefitRefundsController,OwnerCardReturnsController,CustomerCardReturnsController], providers: [
    { provide: OPTIONS, useValue: options },
    // Live activation remains disabled until deployment, MFA and external readiness are accepted.
    {provide:PilotPrograms,useValue:new PilotPrograms({db:options.db,onboarding,encryptionKey:options.encryptionKey,now:options.now})},
    {provide:BenefitTransfers,useValue:new BenefitTransfers({db:options.db,onboarding,encryptionKey:options.encryptionKey})},
    {provide:ExitHandovers,useValue:new ExitHandovers({db:options.db,onboarding,encryptionKey:options.encryptionKey})},
    {provide:OperationCases,useValue:new OperationCases({db:options.db,onboarding,encryptionKey:options.encryptionKey})},
    {provide:StoreOperations,useValue:new StoreOperations({db:options.db,onboarding})},
    {provide:SubscriptionRefunds,useValue:new SubscriptionRefunds({db:options.db,onboarding,encryptionKey:options.encryptionKey})},
    {provide:Subscriptions,useValue:new Subscriptions({db:options.db,onboarding,encryptionKey:options.encryptionKey,now:options.now})},
    {provide:Reconciliation,useValue:new Reconciliation({db:options.db,onboarding,encryptionKey:options.encryptionKey,wechat:options.wechatPay,alipay:options.alipay,now:options.now})},
    {provide:MemberImports,useValue:new MemberImports({db:options.db,onboarding,encryptionKey:options.encryptionKey})},
    { provide: Payments, useValue: payments },
    {provide:ChannelRefunds,useValue:new ChannelRefunds({db:options.db,onboarding,encryptionKey:options.encryptionKey,wechat:options.wechatPay,alipay:options.alipay})},
    {provide:PaymentResolutions,useFactory:(mixed:MixedSettlements,purchases:PurchaseAgreements)=>new PaymentResolutions({db:options.db,onboarding,payments,mixed,purchases}),inject:[MixedSettlements,PurchaseAgreements]},
    {provide:MixedSettlements,useValue:new MixedSettlements({db:options.db,onboarding,encryptionKey:options.encryptionKey,payments})},
    { provide: Onboarding, useValue: onboarding },
    { provide: OwnerManagement, useValue: new OwnerManagement({ db: options.db, onboarding }) },
    { provide: StoreAccess, useValue: new StoreAccess({ db: options.db, onboarding }) },
    { provide: ServiceOrders, useValue: new ServiceOrders({ db: options.db, onboarding }) },
    { provide: CashSettlement, useValue: new CashSettlement({ db: options.db, onboarding }) },
    { provide: OrderAdjustments, useValue: new OrderAdjustments({ db: options.db, onboarding }) },
    { provide: CashRefunds, useValue: new CashRefunds({ db: options.db, onboarding, now: options.now }) },
    { provide: MemberIdentity, useValue: new MemberIdentity({ db: options.db, onboarding, encryptionKey: options.encryptionKey, now: options.now }) },
    { provide: MemberRecovery, useValue: new MemberRecovery({ db: options.db, onboarding, encryptionKey: options.encryptionKey, now: options.now }) },
    { provide: CardReturns, useValue: new CardReturns({db:options.db,onboarding}) },
    { provide: BenefitRefunds, useValue: new BenefitRefunds({db:options.db,onboarding}) },
    { provide: PunchCards, useValue: new PunchCards({db:options.db,onboarding,encryptionKey:options.encryptionKey,now:options.now}) },
    { provide: StoredValueConsumption, useValue: new StoredValueConsumption({db:options.db,onboarding,encryptionKey:options.encryptionKey,now:options.now}) },
    { provide: CashTopups, useValue: new CashTopups({db:options.db,onboarding,now:options.now}) },
    { provide: PurchaseAgreements, useValue: new PurchaseAgreements({db:options.db,onboarding,now:options.now}) },
  ] })
  class ApplicationModule {}
  const app = await NestFactory.create(ApplicationModule, { logger: false, bodyParser: false });
  app.use(helmet({ contentSecurityPolicy: false }));
  app.enableCors({ origin: options.adminOrigin, credentials: true });
  app.use(recoveryGate(options.db));
  app.use('/api/payments/alipay/callback',raw({type:'application/x-www-form-urlencoded',limit:'1mb'}));
  app.use('/api/payments/wechat/callback',json({limit:'2mb',verify:(req,_res,buffer)=>{(req as Request & {rawBody?:Buffer}).rawBody=Buffer.from(buffer);}}));
  const importJson=json({limit:'1mb'});
  app.use(/^\/api\/(merchant\/owner|platform)\/stores\/[a-f0-9-]{36}\/member-imports\/uploads\/?$/,(req:Request,res:Response,next:NextFunction)=>importJson(req,res,(error?:{type?:string})=>{
    if(error)return res.status(error.type==='entity.too.large'?413:400).json({code:'IMPORT_BODY_INVALID',message:'请上传有界的有效JSON；CSV原文件最多512KB'});
    next();
  }));
  const billJson=json({limit:'6mb'});
  app.use(/^\/api\/merchant\/owner\/stores\/[a-f0-9-]{36}\/reconciliation\/\d{4}-\d{2}-\d{2}\/uploads\/?$/,(req:Request,res:Response,next:NextFunction)=>billJson(req,res,(error?:{type?:string})=>{
    if(error)return res.status(error.type==='entity.too.large'?413:400).json({code:'BILL_BODY_INVALID',message:'请提交有效JSON；原始账单最多4MB'});next();
  }));
  const caseJson=json({limit:'1mb'});
  app.use(/^\/api\/(merchant\/owner|platform|customer)\/stores\/[a-f0-9-]{36}\/operation-cases\/[a-f0-9-]{36}\/files\/?$/,(req:Request,res:Response,next:NextFunction)=>caseJson(req,res,(error?:{type?:string})=>{if(error)return res.status(error.type==='entity.too.large'?413:400).json({code:'CASE_BODY_INVALID',message:'请提交有效JSON，原凭证每份最多512KB'});next();}));
  app.use(json({ limit: '16kb' , verify: (req, _res, buffer) => { (req as Request & { rawBody?:Buffer }).rawBody=Buffer.from(buffer); } }));
  app.use(cookieParser());
  const attempts = new Map<string, { count: number; resetsAt: number }>();
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    const platformWrite = req.method === 'POST' && (req.path.startsWith('/api/platform') || req.path.startsWith('/api/auth/platform'));
    if (platformWrite && req.headers.origin !== options.adminOrigin) return res.status(403).json({ code: 'ORIGIN_DENIED', message: '请从平台工作台发起操作' });
    if (req.method === 'POST' && (req.path.includes('/auth/') || req.path.endsWith('/owner-invitation') || req.path.endsWith('/cashier-invitation'))) {
      const now = Date.now();
      for (const [key, value] of attempts) if (value.resetsAt <= now) attempts.delete(key);
      const key = `${req.ip}:${req.path}`;
      const window = attempts.get(key) || { count: 0, resetsAt: now + 60000 };
      window.count++;
      attempts.set(key, window);
      if (window.count > (options.loginRateLimit ?? 20)) return res.status(429).json({ code: 'RATE_LIMITED', message: '操作过于频繁，请一分钟后重试' });
    }
    next();
  });
  app.useGlobalFilters(new HttpErrors());
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('青禾 T01–T31 与 W01 店主管理接口').setVersion('0.32.0').addBearerAuth().addCookieAuth('platform_session').addCookieAuth('merchant_session', { type: 'apiKey', in: 'cookie' }, 'merchant_session').build());
  SwaggerModule.setup('api/docs', app, document);
  return app;
}

