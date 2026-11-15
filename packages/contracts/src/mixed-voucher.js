export const supplementNames={wechat:'微信',alipay:'支付宝',cash:'现金',external:'外部实收'};
export const mixedStateNames={awaiting_confirmation:'待会员确认',awaiting_payment:'待固定方式补款',unknown:'补款结果未知，继续冻结',review:'异常待核实，继续冻结',completed:'整单完成',cancelled:'已明确取消'};
export function formatMixed(m){
 const s=m.snapshot,money=v=>(Number(v)/100).toFixed(2),manual=m.manualReceipt;
 return [
  `混合结算 ${m.number}`,`${s.subject.storeName} · ${s.subject.legalName}`,
  `会员 ${s.member.name} / ${s.member.number}`,`服务单 ${m.orderId} · 价格版本 ${s.order.pricingVersion}`,
  ...s.order.items.map(i=>`${i.name} × ${i.quantity} · ¥${money(i.payableFen)}`),
  `整单应付 ¥${money(s.order.totalFen)}`,
  `储值 ¥${money(s.storedFen)}（本金 ¥${money(s.principalFen)} / 赠额 ¥${money(s.bonusFen)} / 待核实 ¥${money(s.unknownFen||'0')}）`,
  `仅用${supplementNames[s.method]}补 ¥${money(s.supplementFen)}`,
  m.receipt?'补款确认后整单完成；已扣原储值。':'储值仅冻结，补款确认前不扣余额、不完成服务。',
  `状态 ${mixedStateNames[m.state]}`,m.reviewReason||'',
  m.state==='awaiting_confirmation'?`本人确认有效至 ${m.expiresAt}；过期不自动释放冻结。`:'',
  m.receivedSupplementFen?`实际确认补款 ¥${money(m.receivedSupplementFen)}${m.receipt?' · 已应用整单':' · 尚未应用，保留核实'}`:'',
  manual?`实际收款 ${manual.receivedAt} · 收款登记 ${manual.bookedAt} · 人工确认，尚未对账`:'',
  manual?.businessReference?`外部来源 ${manual.externalChannel} · 业务凭据 ${manual.businessReference}`:'',
  manual?`收款核验：${manual.evidence}`:'',
  m.receipt?`凭证 ${m.receipt.number} · 补款发生 ${m.receipt.paidAt} · 整单记账 ${m.receipt.bookedAt}`:'',
  `明细校验值 ${m.snapshotHash}`,
 ].filter(Boolean).join('\n');
}
