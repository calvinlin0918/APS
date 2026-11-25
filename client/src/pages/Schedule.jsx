import React, { useEffect, useMemo, useState } from 'react'
import { Button, Card, Row, Col, Statistic, Table, Tag, Space, message, Alert, Empty } from 'antd'
import { get, post } from '../api.js'

function dayList(startISO, days) {
  const out = []
  const base = new Date(`${startISO}T00:00:00`)
  for (let i = 0; i < days; i++) {
    const d = new Date(base.getTime() + i * 86400000)
    out.push({ iso: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, label: `${d.getMonth() + 1}/${d.getDate()}` })
  }
  return out
}

export default function Schedule({ onRan }) {
  const [run, setRun] = useState(null)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const loadLatest = async () => {
    setLoading(true)
    try {
      const runs = await get('/schedule/runs')
      if (!runs.length) { setRun(null); setData(null); return }
      const r = runs[0]
      setRun(r)
      setData(await get(`/schedule/${r.id}`))
    } catch (e) { message.error(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { loadLatest() }, [])

  const doRun = async () => {
    setBusy(true)
    try {
      const r = await post('/schedule/run', {})
      message.success(`排产完成：${r.stats.orders} 单 / ${r.stats.tasks} 个任务 / 用 ${r.stats.machines_used} 台机`)
      await loadLatest()
      onRan?.()
    } catch (e) { message.error(e.message) } finally { setBusy(false) }
  }

  const gantt = useMemo(() => {
    if (!data?.tasks?.length) return null
    const days = 14
    const startISO = data.tasks.map((t) => t.plan_start).sort()[0].slice(0, 10)
    const dl = dayList(startISO, days)
    const t0 = new Date(`${dl[0].iso}T00:00:00`).getTime()
    const span = days * 86400000
    const lanes = [...new Set(data.tasks.map((t) => t.machine_serial))].sort()
    const rows = lanes.map((m) => ({
      machine: m,
      bars: data.tasks.filter((t) => t.machine_serial === m).map((t) => {
        const s = new Date(t.plan_start.replace(' ', 'T')).getTime()
        const e = new Date(t.plan_end.replace(' ', 'T')).getTime()
        const left = Math.max(0, ((s - t0) / span) * 100)
        const width = Math.min(100 - left, ((e - s) / span) * 100)
        return { ...t, left, width: Math.max(width, 0.4) }
      }),
    }))
    return { dl, rows }
  }, [data])

  const promiseCols = [
    { title: '订单号', dataIndex: 'order_no', width: 110 },
    { title: 'PO号', dataIndex: 'po_no', width: 60 },
    { title: '零件号', dataIndex: 'part_no7', width: 95, render: (v) => <span style={{ fontFamily: 'monospace' }}>{v}</span> },
    { title: '数量', dataIndex: 'qty', width: 70, align: 'right' },
    { title: '预计完工', dataIndex: 'plan_finish', width: 140 },
    { title: '客户交期', dataIndex: 'due_date', width: 105, render: (v) => v || <span style={{ color: '#8b95a4' }}>—</span> },
    { title: '承诺交期', dataIndex: 'promise_date', width: 110, render: (v) => <b style={{ color: '#1f6feb' }}>{v}</b> },
    {
      title: '交期差', dataIndex: 'late_days', width: 90, align: 'right',
      render: (v) => (v == null ? '—' : v > 0
        ? <Tag color="red">超 {v} 天</Tag>
        : <Tag color="green">富余 {-v} 天</Tag>),
    },
    { title: '机台序列号', dataIndex: 'end_machine_serial', width: 120, render: (v) => <span style={{ fontFamily: 'monospace' }}>{v}</span> },
    { title: '新设备', dataIndex: 'is_new_machine', width: 80, render: (v) => (v ? <Tag color="gold">是</Tag> : '—') },
  ]

  return (
    <>
      <Alert
        type="info" showIcon style={{ marginBottom: 12 }}
        message="排产口径：仅排「数控加工」工序｜每日 08:00–17:00（480 分钟）｜交期 = 预计完工 + 7 个自然日｜去毛刺+缓冲按一半时间占用机台"
        action={<Button type="primary" loading={busy} onClick={doRun}>运行排产</Button>}
      />

      {!data?.tasks?.length ? (
        <Card><Empty description={loading ? '读取中…' : '还没有排产批次，点右上角「运行排产」'} /></Card>
      ) : (
        <>
          <Row gutter={12} style={{ marginBottom: 12 }}>
            <Col span={5}><Card size="small"><Statistic title="批次" value={run?.run_no} valueStyle={{ fontSize: 15 }} /></Card></Col>
            <Col span={5}><Card size="small"><Statistic title="订单" value={data.run.stats_json ? JSON.parse(data.run.stats_json).orders : 0} suffix="单" /></Card></Col>
            <Col span={5}><Card size="small"><Statistic title="任务" value={data.tasks.length} suffix="个" /></Card></Col>
            <Col span={5}><Card size="small"><Statistic title="使用机台" value={new Set(data.tasks.map((t) => t.machine_serial)).size} suffix="台" /></Card></Col>
            <Col span={4}><Card size="small"><Statistic title="新设备任务" value={data.tasks.filter((t) => t.is_new_machine).length} valueStyle={{ color: '#a15c00' }} /></Card></Col>
          </Row>

          <Card title="机台甘特（前 14 天）" size="small" style={{ marginBottom: 12 }}>
            <div style={{ overflowX: 'auto' }}>
              <div style={{ minWidth: 900 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', borderBottom: '1px solid #eee' }}>
                  <div style={{ fontSize: 12, color: '#8b95a4', padding: '6px 4px' }}>机台</div>
                  <div style={{ display: 'grid', gridTemplateColumns: `repeat(${gantt.dl.length},1fr)` }}>
                    {gantt.dl.map((d) => <div key={d.iso} style={{ fontSize: 11, color: '#8b95a4', textAlign: 'center', padding: '6px 0', borderLeft: '1px solid #f2f4f7' }}>{d.label}</div>)}
                  </div>
                </div>
                {gantt.rows.map((r) => (
                  <div key={r.machine} style={{ display: 'grid', gridTemplateColumns: '110px 1fr', borderBottom: '1px solid #f5f6f8' }}>
                    <div style={{ fontFamily: 'monospace', fontSize: 12, padding: '10px 4px' }}>{r.machine}</div>
                    <div style={{ position: 'relative', height: 40 }}>
                      <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: `repeat(${gantt.dl.length},1fr)` }}>
                        {gantt.dl.map((d) => <span key={d.iso} style={{ borderLeft: '1px solid #f2f4f7' }} />)}
                      </div>
                      {r.bars.map((b) => (
                        <div key={`${b.order_no}-${b.po_no}`}
                          title={`${b.order_no} PO${b.po_no} ${b.part_no7} ${b.plan_qty}件\n${b.plan_start} → ${b.plan_end}`}
                          style={{
                            position: 'absolute', left: `${b.left}%`, width: `${b.width}%`, top: 8, height: 24,
                            background: b.is_new_machine ? '#d97706' : '#2563eb', color: '#fff',
                            borderRadius: 4, fontSize: 10.5, lineHeight: '24px', paddingLeft: 5,
                            overflow: 'hidden', whiteSpace: 'nowrap',
                          }}>
                          {b.order_no} PO{b.po_no} · {b.plan_qty}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <Space style={{ marginTop: 8 }}>
              <span><Tag color="blue">常规任务</Tag></span>
              <span><Tag color="gold">新设备（该零件首次上这台机）</Tag></span>
            </Space>
          </Card>

          <Card title={`交期表（${data.promises.length} 单）`} size="small">
            <Table rowKey={(r) => `${r.order_no}-${r.po_no}`} size="small" bordered
              dataSource={data.promises} columns={promiseCols} pagination={{ pageSize: 15, size: 'small' }} />
          </Card>
        </>
      )}
    </>
  )
}
