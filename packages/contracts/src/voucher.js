// Runtime-only client entry: no server validation code or native dependencies.
const yuan=(fen)=>{const digits=fen.padStart(3,'0');return digits.slice(0,-2)+'.'+digits.slice(-2);};
export function formatPurchaseVoucher(p){
 const {subject,offer}=p.snapshot;
 return ['购买约定凭证（非收款凭证）',`单号：${p.number}`,`会员：${p.memberName} / ${p.memberNo}`,`门店：${subject.storeName}`,`经营主体：${subject.legalName}`,`登记编号：${subject.registrationNo}`,`经营地址：${subject.businessAddress}`,`主体版本：${subject.version}`,`套餐：${offer.name} / 第${offer.version}版`,`实付约定：${yuan(offer.priceFen)}元`,offer.kind==='stored_value'?`赠额：${yuan(offer.bonusFen)}元`:`总次数：${offer.totalUses}次`,`适用服务：${offer.services.map(s=>`${s.name}（第${s.serviceVersion}版，约定售价${yuan(s.priceFen)}元）`).join('、')}`,`扣款规则：${offer.deductionRule}`,`退款规则：${offer.refundCalculationRule}`,`退款补充说明：${offer.refundRule}`,`补充约定：${offer.agreementText}`,'有效期：无自动失效日期',`创建：${p.createdAt}`,`状态：${p.confirmation?`已确认 / ${p.confirmation.mode==='online'?'顾客线上':'店员线下核验'} / ${p.confirmation.confirmedAt}`:'待顾客确认'}`,p.confirmation?.evidence?`确认依据：${p.confirmation.evidence}`:'',`快照校验值：${p.snapshotHash}`,'本凭证仅记录约定；是否收款及发放以另行产生的交易凭证为准。'].filter(Boolean).join('\n');
}
export function formatTopupReceipt(r){
 const c=r.result;
 return [`现金充值记录：${r.status==='issued'?'已登记并发放':r.status==='cancelled'?'未收款已取消':'待收现金，未发放'}`,`充值预占编号：${r.id}`,c?`凭证：${c.number}`:'',`${r.status==='issued'?'实付本金':'约定本金'}：${yuan(r.amountFen)}元`,`约定赠额：${yuan(r.purchase.snapshot.offer.bonusFen)}元`,c?.receivedAt?`实际收现金：${c.receivedAt}`:'',c?`记账：${c.bookedAt}`:'',c?.reason||'尚未登记收款，不代表已经付款。',r.status==='issued'?'现金人工确认，尚未核对；不表示微信或支付宝渠道交易。':r.status==='cancelled'?'取消登记已核实未收现金，未发放本金与赠额。':'尚未确认收妥现金，未发放权益。','以下为本次购买的原约定：',formatPurchaseVoucher(r.purchase)].filter(Boolean).join('\n');
}
export function formatStoredValue(p){
 const s=p.snapshot,r=p.receipt;
 return [r?'储值消费凭证（本次无现金收款）':'本次服务储值扣款确认单（尚未扣款）',r?`凭证：${r.number}`:`确认单：${p.id}`,`门店：${s.subject.storeName}`,`经营主体：${s.subject.legalName}`,`会员：${s.member.name} / ${s.member.number}`,`服务单：${s.order.id} / 锁价第${s.order.pricingVersion}版`,`主要服务人员：${s.order.staffName}`,...s.order.items.map(v=>`${v.name} × ${v.quantity}，本行应付${yuan(v.payableFen)}元`),`服务应付：${yuan(s.order.totalFen)}元`,`本次扣本金：${yuan(s.principalFen)}元`,`本次扣赠额：${yuan(s.bonusFen)}元`,'仅使用约定服务适用批次，先充先用，按原本金与赠额比例扣减。',...s.allocations.map(v=>`第${v.lineNumber}行 / ${v.offerName}：本金${yuan(v.principalFen)}元，赠额${yuan(v.bonusFen)}元；原充值凭证 CZ-${v.lotId.toUpperCase()}`),`服务完成：${s.order.serviceOccurredAt}`,r?`本人确认及扣款：${r.confirmedAt}`:`确认有效至：${p.expiresAt}`,r?`本次扣款后本金${yuan(r.balancePrincipalFen)}元，赠额${yuan(r.balanceBonusFen)}元`:'价格、余额、归属或结算方案变化需重新确认。',`状态：${({pending:'待本人确认',stale:'已失效，请店员重新生成',expired:'已过期，请店员重新生成',completed:'已确认并完成扣款'})[p.status]}`,`明细校验值：${p.snapshotHash}`].join('\n');
}
