import React, { useEffect, useState } from 'react';
import { Alert, Button, Spin } from 'antd';
import type { DailySummary } from '@salon/contracts';
import { request } from './request';
import { displayTime, money } from './format';

export default function DailyView({ storeId, day, onAccessError, onRefunds }: { storeId: string; day: string; onAccessError: (error: unknown) => void; onRefunds: () => void }) {
  const [data, setData] = useState<DailySummary>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined); setError('');
    request<DailySummary>(`/merchant/owner/stores/${storeId}/daily-summary/${day}`, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(err => { if (!controller.signal.aborted) { onAccessError(err); setError((err as Error).message); } });
    return () => controller.abort();
  }, [storeId, day, attempt, onAccessError]);
  if (error) return <section className="panel"><Alert type="error" showIcon title="日结查询失败" description={error}/><Button onClick={() => setAttempt(n => n + 1)}>重试日结查询</Button></section>;
  if (!data) return <section className="panel"><Spin/><span className="muted"> 正在查询日结…</span></section>;
  const cards = [
    ...(data.channelRefunds?[{key:'channel-refund-bank',title:'记账渠道退款',amount:data.channelRefunds.bankFen,note:'可信原路退款事实，原收款与服务消费保留'},{key:'channel-refund-cash',title:'原现金补款退款',amount:data.channelRefunds.cashFen,note:'实际退妥并核实，计入记账现金净额'},{key:'channel-refund-external',title:'原外部补款退款',amount:data.channelRefunds.externalFen,note:'原外部来源退付，不计现金净额'},{key:'mixed-restore-principal',title:'混合消费恢复本金',amount:data.channelRefunds.restoredPrincipalFen,note:'按原消费坐标恢复，不重复计现金退款'},{key:'mixed-restore-bonus',title:'混合消费恢复赠额',amount:data.channelRefunds.restoredBonusFen,note:`当前未决退款子项${data.channelRefunds.pendingItemCount}项`}]:[]),
    ...(data.fundHandling?[{key:'unapplied-booked',title:'当日未应用渠道款',amount:data.fundHandling.unappliedBookedFen,note:'按系统记账日；已包含在对应渠道收款中，不重复相加'},{key:'unapplied-current',title:'当前已收未应用款',amount:data.fundHandling.currentUnappliedFen,note:`当前${data.fundHandling.currentUnappliedCount}笔；核实记录不代表已退款`},{key:'refund-pending',title:'已登记待退渠道款',amount:data.fundHandling.refundPendingFen,note:`已包含在未应用款中；当日放弃${data.fundHandling.abandonedOrderCount}单不计服务消费`}]:[]),
    ...(data.mixed?[{key:'mixed-total',title:'混合结算完成整单',amount:data.mixed.completedAmountFen,note:`${data.mixed.count}单，按完成记账日；服务发生日另计`},{key:'mixed-stored',title:'混合单储值扣减',amount:data.mixed.storedFen,note:'已包含在储值本金赠额扣减中，不重复相加'},{key:'mixed-supplement',title:'混合单完成补款',amount:data.mixed.supplementFen,note:'已计对应现金、外部或渠道收款，不重复相加'},{key:'mixed-unapplied',title:'补款收到尚未应用',amount:data.mixed.unappliedSupplementFen,note:`当日记账款；当前待处理${data.mixed.pendingCount}单`},{key:'mixed-frozen-p',title:'当前混合冻结本金',amount:data.mixed.frozenPrincipalFen,note:'当前状态，不是当日扣款；未知不释放'},{key:'mixed-frozen-g',title:'当前混合冻结赠额',amount:data.mixed.frozenBonusFen,note:'当前状态，补款收妥并核验后扣减'}]:[]),
    ...(data.channelPrepayments||[]).map(v=>({key:'prepay-'+v.channel+'-'+v.purpose,title:(v.channel==='wechat'?'微信':'支付宝')+(v.purpose==='stored_value'?'充值':'次卡购买'),amount:v.amountFen,note:`${v.count}笔，渠道成功日；记账${money(v.bookedAmountFen)}；未发放款${money(v.unappliedAmountFen)}；发本金${money(v.issuedPrincipalFen)}、赠额${money(v.issuedBonusFen)}、次数${v.issuedUses}；当前待核实${v.pendingCount}笔，不计现金或服务消费`})),
    ...(data.wechatPayments?[{key:'wechat-actual',title:'微信服务确认已收',amount:data.wechatPayments.amountFen,note:`${data.wechatPayments.count}笔，按渠道成功日，尚未对账`},{key:'wechat-booked',title:'微信收款记账',amount:data.wechatPayments.bookedAmountFen,note:`未应用款${money(data.wechatPayments.unappliedAmountFen)}，当前待核实${data.wechatPayments.pendingCount}笔，不计现金净额`}]:[]),
    ...(data.alipayPayments?[{key:'alipay-actual',title:'支付宝服务确认已收',amount:data.alipayPayments.amountFen,note:`${data.alipayPayments.count}笔，按渠道成功日，尚未对账`},{key:'alipay-booked',title:'支付宝收款记账',amount:data.alipayPayments.bookedAmountFen,note:`未应用款${money(data.alipayPayments.unappliedAmountFen)}，当前待核实${data.alipayPayments.pendingCount}笔，不计现金净额`}]:[]),
    ...(data.simulatedPayments?[{key:'simulated',title:'模拟支付验收',amount:data.simulatedPayments.amountFen,note:`${data.simulatedPayments.count}笔，不计实际收款或正式服务日结；未应用款${money(data.simulatedPayments.unappliedAmountFen)}，当前待核实${data.simulatedPayments.pendingCount}笔`}]:[]),
    {key:'card-return-actual',title:'退卡现金实退',amount:data.cardReturns.amountFen,note:`${data.cardReturns.count}笔现金 · 按实际退款日`},
    {key:'card-return-booked',title:'退卡现金记账',amount:data.cardReturns.bookedAmountFen,note:'按记账日扣减现金净额，非服务退款'},
    {key:'card-return-gift',title:'退卡赠额注销',amount:data.cardReturns.cancelledBonusFen,note:`注销${data.cardReturns.cancelledUses}次 · 完成${data.cardReturns.closedCount}笔，含零本金${data.cardReturns.zeroCount}笔；赠额不退现金`},
    {key:'stored-restored-principal',title:'储值本金恢复',amount:data.storedValue.restoredPrincipalFen,note:'按恢复完成登记日，非现金退款'},
    {key:'stored-restored-bonus',title:'储值赠额恢复',amount:data.storedValue.restoredBonusFen,note:'按原分摊恢复，不兑换现金'},
    {key:'punch-issued',title:'次卡次数发放',amount:data.punchCards.issuedPrincipalFen,note:`${data.punchCards.issuedUses}次 · 原实付价值（预付本金的组成）`},
    {key:'punch-redeemed',title:'次卡服务核销',amount:data.punchCards.redeemedValueFen,note:`${data.punchCards.redeemedUses}次 · 原购买实付分摊，无新增现金`},
    {key:'punch-restored',title:'次卡原次数恢复',amount:data.punchCards.restoredValueFen,note:`恢复${data.punchCards.restoredUses}次 · 当日撤销调整，无现金退款`},
    ...(data.openingBenefits?[{key:'opening-principal',title:'期初本金入账',amount:data.openingBenefits.postedPrincipalFen,note:'历史期初权益，不计本期实收'},{key:'opening-bonus',title:'期初赠额入账',amount:data.openingBenefits.postedBonusFen,note:'历史原约定权益，不兑换现金'},{key:'opening-unknown',title:'期初待核实余额',amount:data.openingBenefits.postedUnknownFen,note:'单独记账，不默认视为可退本金'},{key:'unknown-consumed',title:'待核实余额消费',amount:data.openingBenefits.consumedUnknownFen,note:`另有${data.openingBenefits.unknownBasisUses}次原本金待核实核销，未计入已核验服务金额合计`},{key:'unknown-restored',title:'待核实余额恢复',amount:data.openingBenefits.restoredUnknownFen,note:'恢复原未知区间，不计现金退款'}]:[]),
    {key:'stored-principal',title:'储值本金扣减',amount:data.storedValue.principalFen,note:'按扣款登记日；不重复计现金收入'},
    {key:'stored-bonus',title:'储值赠额扣减',amount:data.storedValue.bonusFen,note:'按扣款登记日；与本金分别记账'},
    {key:'topup-actual',title:'预付现金实收',amount:data.topups.amountFen,note:`${data.topups.count} 笔 · 按实际收现金日`},
    {key:'topup-booked',title:'预付现金记账',amount:data.topups.bookedAmountFen,note:'按系统记账日；不计服务消费'},
    {key:'principal-issued',title:'预付本金发放',amount:data.topups.principalIssuedFen,note:'当日发放变动，非当前剩余余额'},
    {key:'bonus-issued',title:'充值赠额发放',amount:data.topups.bonusIssuedFen,note:'当日赠额变动，不是现金收入'},
    { key: 'cash', title: '服务现金实收', amount: data.cash.amountFen, note: `${data.cash.receiptCount} 笔 · 按记账日` },
    { key: 'service', title: '服务消费', amount: data.service.amountFen, note: `${data.service.orderCount} 单 / ${data.service.quantity} 份 · 按服务发生日${data.openingBenefits?.unknownBasisUses?` · 另有${data.openingBenefits.unknownBasisUses}次原本金待核实，未计入金额合计`:''}` },
    { key: 'external', title: '外部款实收', amount: data.external.amountFen, note: `${data.external.receiptCount} 笔 · 按实际收款日` },
    { key: 'external-booked', title: '外部款记账', amount: data.externalBooked.amountFen, note: `${data.externalBooked.receiptCount} 笔 · 按记账日` },
    { key: 'waived', title: '免单原价', amount: data.waived.originalAmountFen, note: `${data.waived.orderCount} 单 · 实收为零` },
    { key: 'refund', title: '现金退款', amount: data.refunds.amountFen, note: `${data.refunds.count} 笔 · 按实际退款日` },
    { key: 'refund-booked', title: '退款记账', amount: data.refundBooked.amountFen, note: `${data.refundBooked.count} 笔 · 按系统记账日` },
    { key: 'correction', title: '错误登记撤销', amount: data.corrections.amountFen, note: `${data.corrections.count} 笔 · 按记账日，无现金支出` },
    { key: 'cash-net', title: '记账现金净额', amount: data.cashNetFen, note: '服务现金＋预付现金记账 − 服务退款记账 − 退卡现金记账 − 原现金补款退款 − 错误登记撤销' },
  ];
  const groups = [
    ...(data.channelRefunds?[{title:'原路退款与权益恢复',description:'原资金事实和服务消费保留；只按完成子项分列退款和原权益恢复，银行退款不冒充现金支出。',keys:['channel-refund-bank','channel-refund-cash','channel-refund-external','mixed-restore-principal','mixed-restore-bonus']}]:[]),
    ...(data.fundHandling?[{title:'未决与重复款',description:'所有可信流水分别保留，尚未应用和待退记录分列；实际原路退款及对账另行核实。',keys:['unapplied-booked','unapplied-current','refund-pending']}]:[]),
    ...(data.mixed?[{title:'混合结算与冻结',description:'整单、储值和补款分别展示；已计入对应收款和服务汇总，请勿重复相加。',keys:['mixed-total','mixed-stored','mixed-supplement','mixed-unapplied','mixed-frozen-p','mixed-frozen-g']}]:[]),
    ...(data.channelPrepayments?[{title:'渠道充值与次卡购买',description:'充值及次卡预付按渠道单列，成功收款与权益发放分开核实，不计现金或服务消费。',keys:data.channelPrepayments.map(v=>'prepay-'+v.channel+'-'+v.purpose)}]:[]),
    ...(data.wechatPayments?[{title:'微信服务收款',description:'渠道确认与记账日分别展示，尚未与账单核对，不与现金或模拟款混合。',keys:['wechat-actual','wechat-booked']}]:[]),
    ...(data.alipayPayments?[{title:'支付宝服务收款',description:'渠道确认与记账日分别展示，尚未与账单核对，不与现金或模拟款混合。',keys:['alipay-actual','alipay-booked']}]:[]),
    ...(data.simulatedPayments?[{title:'模拟验收（独立）',description:'仅用于本地测试，不计实际收款和正式服务消费。',keys:['simulated']}]:[]),
    {title:'指定权益退卡',description:'现金按实际退款日与记账日分别展示；赠额、次数注销不算现金支出，原服务消费保留。',keys:['card-return-actual','card-return-gift']},
    { title: '记账现金', description: '按系统记账日计算净额，不代表已经盘点核对。', keys: ['cash-net', 'cash', 'topup-booked', 'refund-booked','card-return-booked', 'correction'] },
    {title:'充值与权益发放',description:'本金含储值和次卡，赠额分开记账；预付不计服务消费，赠额不计现金收入。',keys:['topup-actual','principal-issued','bonus-issued','stored-principal','stored-bonus','stored-restored-principal','stored-restored-bonus']},
    {title:'次卡发放、核销与恢复',description:'按登记日展示次数及原购买实付价值；现金购卡计入预付现金，渠道购卡另列，均不重复相加。原服务单保留，撤销在发生日单列。',keys:['punch-issued','punch-redeemed','punch-restored']},
    { title: '实际收退款与外部补录', description: '实际发生日与系统记账日可能不同，同一笔款的两种口径不能相加。', keys: ['external', 'refund', 'external-booked'] },
    { title: '服务消费', description: '按服务发生日统计，包含已完成免单，不等同于当日收款。', keys: ['service', 'waived'] },
  ];
  return <section aria-label="日结汇总">
    <div className="summary-note"><Alert type="info" showIcon title="人工确认 · 尚未核对" description="不同口径分别展示，请勿相加作为现金收入。退款保留原收款与服务消费；实际退款日和补登记日可不同，净额只按记账日。"/><p className="muted">营业日：{data.businessDay}（北京时间） · 更新于 {displayTime(data.generatedAt)}</p></div>
    {groups.map(group=><section className="summary-group" key={group.title} aria-label={group.title}><h3>{group.title}</h3><p className="muted">{group.description}</p><div className="summary-grid">{group.keys.map(key=>cards.find(card=>card.key===key)!).map(card=><article className={'metric'+(card.key==='cash-net'?' metric-primary':'')} key={card.key}><h4>{card.title}</h4><div className="metric-value"><small>¥</small><span data-testid={`${card.key}-amount`}>{money(card.amount)}</span></div><p>{card.note}</p></article>)}</div></section>)}
    <Button onClick={onRefunds}>查看当日退款与撤销</Button>
  </section>;
}
