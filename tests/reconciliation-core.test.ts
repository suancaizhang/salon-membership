import {expect,it} from 'vitest';
import type {BillRow,BankFact} from '@salon/contracts';
import {compareBill} from '../packages/business/src/reconciliation-core';
const account = 'a'.repeat(64);
const compareAccount = (rows: BillRow[], facts: BankFact[]) => compareBill(rows, facts, account);
const row=(kind:'payment'|'refund'='payment'):BillRow=>({line:2,kind,dateBasis:'occurred',refundStatus:kind==='refund'?'succeeded':'none',transactionId:'BANK-001',orderNumber:'a'.repeat(32),refundNumber:kind==='refund'?'b'.repeat(32):null,occurredDay:'2026-11-14',amountFen:'5800',feeFen:'35',merchantIncomeFen:'5800'});
const fact=(kind:'payment'|'refund'='payment'):BankFact=>({...row(kind),requestedDay:kind==='refund'?'2026-11-14':null,state:'succeeded',id:'fact-1',attemptId:'attempt-1',fundId:'fund-1',caseId:kind==='refund'?'case-1':null,applied:true});

it('差异跟进按账户隔离，无行号的手续费差异也不串户', () => {
  const keys = (key: string) => compareBill(
    [ { ...row(), feeFen: null } ], [ { ...fact(), transactionId: 'other' } ], key,
  ).issues.map(i => i.key);
  const first = keys(account);
  expect(first).toHaveLength(3);
  expect(first.every(key => /^[a-f0-9]{64}$/.test(key))).toBe(true);
  expect(keys(account)).toEqual(first);
  expect(new Set([...first, ...keys('b'.repeat(64))]).size).toBe(6);
});

it('同一行号换交易、退款请求或收退种类后生成独立差异', () => {
  const entries = [row(), { ...row(), transactionId: 'different' },
    row('refund'), { ...row('refund'), refundNumber: 'other' }];
  const keys = entries.map(entry => compareAccount([entry], []).issues[0].key);
  expect(new Set(keys).size).toBe(entries.length);
});

it('同一差异的显示文案不参与编号，金额证据仍按本次账单展示', () => {
  const mismatch = (amountFen: string) => compareAccount([{ ...row(), amountFen }], [fact()]).issues[0];
  const first = mismatch('123');
  const corrected = mismatch('456');
  expect(first.kind).toBe('amount_mismatch');
  expect(corrected.message).not.toBe(first.message);
  expect(corrected.amountFen).toBe('456');
  expect(corrected.key).toBe(first.key);
});

it('两万笔同号记录逐条保留证据，逆序重算同一差异，不能匹配两次', () => {
  const size = 20_000;
  const rows = Array.from({length: size}, (_, i) => ({ ...row(), line: i + 2 }));
  const facts = Array.from({length: size}, (_, i) => ({ ...fact(), id: 'local-' + i }));
  const bill = compareAccount(rows, []);
  const local = compareAccount([], facts);
  expect(bill.matched + local.matched).toBe(0);
  expect(bill.billPaymentFen).toBe((5800n * BigInt(size)).toString());
  expect(bill.issues).toHaveLength(1);
  expect(local.issues).toHaveLength(1);
  expect(bill.issues[0].kind).toBe('bill_duplicate');
  expect(local.issues[0].kind).toBe('local_duplicate');
  expect(bill.issues[0].billLines).toEqual(rows.map(r => r.line));
  expect(local.issues[0].factIds).toEqual(facts.map(f => f.id).sort());
  expect(compareAccount(rows.reverse(), []).issues[0].key).toBe(bill.issues[0].key);
  expect(compareAccount([], facts.reverse()).issues[0].key).toBe(local.issues[0].key);
}, 5000);
it('支付退款逐笔核对，手续费单列，不从消费或原收款金额中扣除',()=>{const b=compareAccount([row(),{...row('refund'),line:3,amountFen:'1200',feeFen:'-7'}],[fact(),{...fact('refund'),id:'refund-1',amountFen:'1200'}]);expect(b).toMatchObject({matched:2,matchedPaymentFen:'5800',matchedRefundRequestFen:'1200',feeFen:'28',feesComplete:true,issues:[]});});
it('重复、漏单及金额不符不互相抵消，即使总金额相同也不能标记核对通过',()=>{const a=row(),r={...row(),line:3,transactionId:'BANK-002',amountFen:'200'},f={...fact(),id:'fact-2',transactionId:'BANK-002',amountFen:'100'};const b=compareAccount([a,{...a,line:4},r],[fact(),f,{...fact(),id:'fact-3',transactionId:'LOCAL-ONLY'}]);expect(b.issues.map(i=>i.kind)).toEqual(expect.arrayContaining(['bill_duplicate','amount_mismatch','local_only']));expect(b.matched).toBe(0);});
it('原交易号、原单号、退款号及业务日都需匹配，未知退款不靠相同金额猜配',()=>{expect(compareAccount([{...row(),orderNumber:'OTHER'}],[fact()]).issues[0].kind).toBe('reference_mismatch');expect(compareAccount([{...row(),occurredDay:'2026-11-13'}],[fact()]).issues[0].kind).toBe('date_mismatch');expect(compareAccount([{...row('refund'),refundNumber:null}],[fact('refund')]).issues[0].kind).toBe('ambiguous_refund');});
it('账单与资金事实一致但权益尚未应用时保留业务差异；无手续费字段不能伪称手续费为零',()=>{const b=compareAccount([{...row(),feeFen:null}],[{...fact(),applied:false}]);expect(b.matched).toBe(1);expect(b.feesComplete).toBe(false);expect(b.issues[0]).toMatchObject({kind:'unapplied',attemptId:'attempt-1'});});
it('微信退款账单按原申请日核对，后日实际退妥不被误报跨日差错，未决申请不能当实际退款',()=>{const r={...row('refund'),dateBasis:'refund_requested' as const,refundStatus:'pending' as const},f={...fact('refund'),requestedDay:'2026-11-14',occurredDay:'2026-11-15',state:'succeeded' as const};expect(compareAccount([r],[f]).issues).toEqual([]);expect(compareAccount([r],[{...f,state:'pending' as const,applied:false}]).issues[0].kind).toBe('refund_unresolved');});
