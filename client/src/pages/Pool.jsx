import React, { useEffect, useMemo, useState } from 'react'
import { Table, Tag, Space, Select, Input, Drawer, Descriptions, Alert, Empty, message } from 'antd'
import { get, put } from '../api.js'

const REASONS = ['无 CNC 工序', '缺设备功能', '缺工期', '无机台可用', '零件号无法解析']

export default function Pool() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [reason, setReason] = useState('')
  const [q, setQ] = useState('')
  const [detail, setDetail] = useState(null)
  const [ops, setOps] = useState([])

  const load = async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (reason) qs.set('reason', reason)
      if (q) qs.set('q', q)
      setRows(await get(`/pool?${qs.toString()}`))
    } catch (e) { message.error(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [reason])

  const openDetail = async (row) => {
    setDetail(row)
    setOps([])
    if (row.part_no7) {
      try {
        const r = await get(`/craft/${row.part_no7}`)
        setOps(r.ops || [])
      } catch { /* 无工艺时忽略 */ }
    }
  }

  const toggleHold = async (row) => {
    const hold = row.state !== 'hold'
    try {
      await put('/pool/hold', { order_no: row.order_no, po_no: row.po_no, part_no: row.part_no, hold })
      message.success(hold ? '已挂起，不参与排产' : '已恢复')
      await load()
    } catch (e) { message.error(e.message) }
  }

  const stats = useMemo(() => {
    const m = {}
    rows.forEach((r) => {
      if (!r.block_reason) { m['可排'] = (m['可排'] || 0) + 1; return }
      r.block_reason.split(' / ').forEach((x) => { m[x] = (m[x] || 0) + 1 })
    })
    return m
  }, [rows])

  const cols = [
    { title: '订单号', dataIndex: 'order_no', width: 120, render: (v) => <b style={{ fontFamily: 'monospace' }}>{v}</b> },
    { title: 'PO号', dataIndex: 'po_no', width: 70 },
    { title: '零件号', dataIndex: 'part_no7', width: 100, render: (v, r) => <span title={r.part_no} style={{ fontFamily: 'monospace' }}>{v || '—'}</span> },
    { title: '数量', dataIndex: 'order_qty', width: 80, align: 'right' },
    { title: '已报工', dataIndex: 'reported_good', width: 80, align: 'right' },
    { title: '剩余', dataIndex: 'remain_qty', width: 80, align: 'right', render: (v) => <b>{v}</b> },
    { title: '下单日', dataIndex: 'order_date', width: 105, render: (v) => <span style={{ color: '#8b95a4' }}>{v}</span> },
    {
      title: '交期', dataIndex: 'due_date', width: 105,
      render: (v) => (v ? <b>{v}</b> : <span style={{ color: '#c0392b' }}>接口未提供</span>),
    },
    { title: '在产机台', dataIndex: 'current_machine', width: 120, render: (v) => v || <span style={{ color: '#8b95a4' }}>—</span> },
    {
      title: '阻断原因', dataIndex: 'block_reason', width: 220,
      render: (v) => (v ? v.split(' / ').map((x) => <Tag color="red" key={x}>{x}</Tag>) : <Tag color="green">可排</Tag>),
    },
    {
      title: '状态', width: 70,
      render: (_, r) => (r.state === 'hold' ? <Tag color="orange">挂起</Tag> : <span style={{ color: '#8b95a4' }}>正常</span>),
    },
    {
      title: '操作', width: 110,
      render: (_, r) => (
        <Space size={8}>
          <a onClick={() => openDetail(r)}>明细</a>
          <a onClick={() => toggleHold(r)}>{r.state === 'hold' ? '恢复' : '挂起'}</a>
        </Space>
      ),
    },
  ]

  return (
    <>
      <Alert
        type="info" showIcon style={{ marginBottom: 12 }}
        message={`订单池共 ${rows.length} 行。口径：下单数量 − max(系统完工数, 报工良品数) > 0，零件须在零件库且工艺册里有「数控加工」工序。阻断统计：${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(' · ') || '无'}`}
      />
      <Space style={{ marginBottom: 12 }}>
        <Select
          style={{ width: 180 }} value={reason} onChange={setReason}
          options={[{ value: '', label: '全部' }, { value: 'none', label: '只看可排' }, { value: 'any', label: '只看被阻断' },
            ...REASONS.map((r) => ({ value: r, label: r }))]}
        />
        <Input.Search placeholder="订单号 / 零件号" style={{ width: 220 }} value={q}
          onChange={(e) => setQ(e.target.value)} onSearch={load} allowClear />
      </Space>

      <Table rowKey={(r) => `${r.order_no}-${r.po_no}-${r.part_no}`} size="small" loading={loading}
        columns={cols} dataSource={rows} pagination={{ pageSize: 20, size: 'small' }} bordered />

      <Drawer title="订单明细" width={620} open={!!detail} onClose={() => setDetail(null)}>
        {detail && (
          <>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="订单号">{detail.order_no}</Descriptions.Item>
              <Descriptions.Item label="PO号">{detail.po_no || '—'}</Descriptions.Item>
              <Descriptions.Item label="零件号" span={2}>{detail.part_no}</Descriptions.Item>
              <Descriptions.Item label="材质">{detail.material || '—'}</Descriptions.Item>
              <Descriptions.Item label="表面处理">{detail.finishing || '—'}</Descriptions.Item>
              <Descriptions.Item label="下单 / 已报 / 剩余">
                {detail.order_qty} / {detail.reported_good} / {detail.remain_qty}
              </Descriptions.Item>
              <Descriptions.Item label="阻断原因">{detail.block_reason || '可排'}</Descriptions.Item>
            </Descriptions>

            <h4 style={{ margin: '18px 0 8px' }}>工艺工序（来自工艺电子册）</h4>
            {ops.length ? (
              <Table
                rowKey="id" size="small" pagination={false} bordered
                dataSource={ops}
                columns={[
                  { title: '工序', dataIndex: 'seq', width: 60 },
                  { title: '工序名', dataIndex: 'op_name' },
                  { title: '设备功能', dataIndex: 'func_raw', width: 130 },
                  {
                    title: '可匹配', dataIndex: 'func_ok', width: 90,
                    render: (v) => (v ? <Tag color="green">是</Tag> : <Tag color="red">否</Tag>),
                  },
                ]}
              />
            ) : <Empty description="该零件在工艺册里没有工序，或零件号未匹配" />}
          </>
        )}
      </Drawer>
    </>
  )
}
