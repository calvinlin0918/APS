import React, { useEffect, useState } from 'react'
import { Table, Switch, Modal, Input, Tag, Space, message, Alert, Progress } from 'antd'
import { get, put } from '../api.js'

export default function Machines({ onChanged }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [blocking, setBlocking] = useState(null)
  const [reason, setReason] = useState('')

  const load = async () => {
    setLoading(true)
    try { setRows(await get('/machines')) } catch (e) { message.error(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  const toggle = async (row, checked) => {
    if (!checked) { setBlocking(row); setReason(''); return }
    await put(`/machines/${row.serial_no}/service`, { in_service: 1, by: '计划员' })
    message.success(`${row.serial_no} 已恢复参与排产`)
    await load(); onChanged?.()
  }

  const confirmBlock = async () => {
    if (!reason.trim()) return message.warning('请填写屏蔽原因')
    await put(`/machines/${blocking.serial_no}/service`, { in_service: 0, reason, by: '计划员' })
    message.success(`${blocking.serial_no} 已屏蔽`)
    setBlocking(null)
    await load(); onChanged?.()
  }

  const cols = [
    { title: '序列号', dataIndex: 'serial_no', width: 130, render: (v) => <b style={{ fontFamily: 'monospace' }}>{v}</b> },
    { title: '车间别名', dataIndex: 'alias', width: 100, render: (v) => v || '—' },
    { title: '机床功能', dataIndex: 'machine_func', width: 120, render: (v, r) => <Space><span>{v || '—'}</span>{r.func_norm && <Tag>{r.func_norm}</Tag>}</Space> },
    {
      title: '当前在产', dataIndex: 'current_part', width: 200,
      render: (v, r) => (v ? <span>{v} <span style={{ color: '#8b95a4' }}>{r.current_order}</span></span> : <span style={{ color: '#8b95a4' }}>空闲</span>),
    },
    {
      title: '在产进度', width: 150,
      render: (_, r) => (r.progress_pct != null
        ? <Progress percent={Math.min(100, Math.round(r.progress_pct))} size="small" />
        : <span style={{ color: '#8b95a4' }}>—</span>),
    },
    { title: '参与排产', dataIndex: 'in_service', width: 110, render: (v, r) => <Switch checked={!!v} onChange={(c) => toggle(r, c)} /> },
    { title: '屏蔽原因', dataIndex: 'block_reason', render: (v) => (v ? <Tag color="red">{v}</Tag> : '—') },
    { title: '同步时间', dataIndex: 'synced_at', width: 170, render: (v) => <span style={{ color: '#8b95a4' }}>{v || '—'}</span> },
  ]

  const off = rows.filter((r) => !r.in_service).length

  return (
    <>
      <Alert
        type="info" showIcon style={{ marginBottom: 12 }}
        message={`共 ${rows.length} 台机台，已屏蔽 ${off} 台。屏蔽的机台不参与排产，也不会生成 Excel 的机台 sheet（可用设备 ${rows.length - off} 台）。`}
      />
      <Table rowKey="serial_no" size="small" loading={loading} columns={cols} dataSource={rows}
        pagination={false} bordered />

      <Modal title={`屏蔽机台 ${blocking?.serial_no || ''}`} open={!!blocking} onOk={confirmBlock} onCancel={() => setBlocking(null)} okText="确认屏蔽">
        <p style={{ color: '#5b6675' }}>屏蔽后该机台不参与排产、不生成 Excel sheet。请填写原因（如：大修、待报废、临时改成别的产线）。</p>
        <Input.TextArea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例：主轴大修，11/25 恢复" />
      </Modal>
    </>
  )
}
