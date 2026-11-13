// Runtime-only client entry: no server validation code or native dependencies.
const yuan=(fen)=>{const digits=fen.padStart(3,'0');return digits.slice(0,-2)+'.'+digits.slice(-2);};
export function formatPurchaseVoucher(p){
 const {subject,offer}=p.snapshot;
 return ['购买约定凭证（非收款凭证）',`单号：${p.number}`,`会员：${p.memberName} / ${p.memberNo}`,`门店：${subject.storeName}`,`经营主体：${subject.legalName}`,`登记编号：${subject.registrationNo}`,`经营地址：${subject.businessAddress}`,`主体版本：${subject.version}`,`套餐：${offer.name} / 第${offer.version}版`,`实付约定：${yuan(offer.priceFen)}元`,offer.kind==='stored_value'?`赠额：${yuan(offer.bonusFen)}元`:`总次数：${offer.totalUses}次`,`适用服务：${offer.services.map(s=>`${s.name}（第${s.serviceVersion}版，约定售价${yuan(s.priceFen)}元）`).join('、')}`,`扣款规则：${offer.deductionRule}`,`退款规则：${offer.refundCalculationRule}`,`退款补充说明：${offer.refundRule}`,`补充约定：${offer.agreementText}`,'有效期：无自动失效日期',`创建：${p.createdAt}`,`状态：${p.confirmation?`已确认 / ${p.confirmation.mode==='online'?'顾客线上':'店员线下核验'} / ${p.confirmation.confirmedAt}`:'待顾客确认'}`,p.confirmation?.evidence?`确认依据：${p.confirmation.evidence}`:'',`快照校验值：${p.snapshotHash}`,'尚未收款或发放权益；实际支付与发放以另行产生的交易凭证为准。'].filter(Boolean).join('\n');
}
