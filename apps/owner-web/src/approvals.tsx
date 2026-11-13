import React, { useEffect, useState } from 'react';
import { Alert, Button, Empty, Spin, Table, Tag } from 'antd';
import type { OwnerApprovalList, OwnerApprovalRecord } from '@salon/contracts';
import { request } from './request';
import { displayTime, money } from './format';

export default function Approvals({ storeId, onAccessError }: { storeId: string; onAccessError: (error: unknown) => void }) {
  const [data, setData] = useState<OwnerApprovalList>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined); setError('');
    request<OwnerApprovalList>(`/merchant/owner/stores/${storeId}/price-approvals`, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(err => { if (!controller.signal.aborted) { onAccessError(err); setError((err as Error).message); } });
    return () => controller.abort();
  }, [storeId, attempt, onAccessError]);
  if (error) return <section className="panel"><Alert type="error" title="批准记录查询失败" description={error}/><Button onClick={() => setAttempt(n => n + 1)}>重试批准查询</Button></section>;
  if (!data) return <section className="panel"><Spin/><span className="muted"> 正在查询批准记录…</span></section>;
  return <section className="panel approvals"><div className="report-toolbar"><h2>改价与免单批准历史</h2><Button onClick={() => setAttempt(n => n + 1)}>刷新记录</Button></div>
    <p className="muted">显示 {data.items.length} 条，按批准时间倒序，最多展示最近 {data.limit} 条。金额单位：元。</p>
    {data.hasMore && <Alert type="info" showIcon title="还有更早的批准记录，本页未全部展示"/>}
    <Table<OwnerApprovalRecord> rowKey={row => `${row.orderId}:${row.version}`} dataSource={data.items} pagination={false} scroll={{ x: 1250 }}
      locale={{ emptyText: <Empty description="本店暂无批准记录"/> }} columns={[
        { title: '批准时间', dataIndex: 'approvedAt', width: 160, render: displayTime },
        { title: '订单编号', dataIndex: 'orderId', width: 140, ellipsis: true },
        { title: '版本', dataIndex: 'version', width: 65 },
        { title: '类型', dataIndex: 'kind', width: 80, render: value => <Tag color={value === 'waiver' ? 'gold' : 'green'}>{value === 'waiver' ? '免单' : '改价'}</Tag> },
        { title: '原价', dataIndex: 'originalTotalFen', width: 90, align: 'right', render: money },
        { title: '批准前应付', dataIndex: 'previousTotalFen', width: 110, align: 'right', render: money },
        { title: '批准后应付', dataIndex: 'approvedTotalFen', width: 110, align: 'right', render: money },
        { title: '原因', dataIndex: 'reason', width: 220 },
        { title: '批准人编号', dataIndex: 'approvedBy', width: 160, ellipsis: true },
      ]}/>
  </section>;
}
