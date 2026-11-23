import React, { useEffect, useState } from 'react'
import { Table, Button, Modal, Form, InputNumber, Input, Space, message, Popconfirm, Alert, Tag } from 'antd'
import { get, post, put, del } from '../api.js'

export default function Durations({ onChanged }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form] = Form.useForm()

  const load = async () => {
    setLoading(true)
    try { setRows(await get('/durations')) } catch (e) { message.error(e.message) } finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  const openNew = () => { setEditing({}); form.resetFields() }
  const openEdit = (row) => { setEditing(row); form.setFieldsValue(row) }

  const save = async () => {
    const v = await form.validateFields()
    try {
      if (editing.id) await put(`/durations/${editing.id}`, v)
      else await post('/durations', v)
      message.success('已保存')
      setEditing(null)
      await load(); onChanged?.()
    } catch (e) { message.error(e.message) }
  }

  const remove = async (row) => {
    await del(`/durations/${row.id}`)
    message.success('已删除')
    await load(); onChanged?.()
  }

  const cols = [
    { title: '零件号', dataIndex: 'part_no7', width: 110, render: (v) => <b style={{ fontFamily: 'monospace' }}>{v}</b> },
    { title: '设备功能', dataIndex: 'func_norm', width: 100, render: (v) => (v ? <Tag>{v}</Tag> : <span style={{ color: '#8b95a4' }}>通用</span>) },
    { title: '基准数量', dataIndex: 'base_qty', width: 100, align: 'right' },
    { title: '生产天数', dataIndex: 'days', width: 100, align: 'right' },
    {
      title: '日产能（件/天）', width: 130, align: 'right',
      render: (_, r) => <b style={{ color: '#1f6feb' }}>{(r.base_qty / r.days).toFixed(1)}</b>,
    },
    { title: '调机换线(h)', dataIndex: 'setup_hours', width: 110, align: 'right' },
    { title: '去毛刺+缓冲(h)', dataIndex: 'deburr_hours', width: 130, align: 'right' },
    { title: '备注', dataIndex: 'note', render: (v) => v || '—' },
    { title: '更新时间', dataIndex: 'updated_at', width: 160, render: (v) => <span style={{ color: '#8b95a4' }}>{v}</span> },
    {
      title: '操作', width: 120,
      render: (_, r) => (
        <Space>
          <a onClick={() => openEdit(r)}>编辑</a>
          <Popconfirm title="删除这条工期？" onConfirm={() => remove(r)}><a style={{ color: '#c0392b' }}>删除</a></Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <>
      <Alert
        type="info" showIcon style={{ marginBottom: 12 }}
        message="计划员经验工期：填「这个零件做多少件要几天」，系统换算日产能 = 基准数量 ÷ 天数，再叠加调机换线与去毛刺缓冲。没录工期的零件不会进排产，会挂在订单池的「缺工期」里。"
      />
      <Space style={{ marginBottom: 12 }}>
        <Button type="primary" onClick={openNew}>新增工期</Button>
        <span style={{ color: '#8b95a4' }}>共 {rows.length} 条</span>
      </Space>
      <Table rowKey="id" size="small" loading={loading} columns={cols} dataSource={rows}
        pagination={{ pageSize: 20, size: 'small' }} bordered />

      <Modal
        title={editing?.id ? '编辑工期' : '新增工期'} open={!!editing} onOk={save} onCancel={() => setEditing(null)} okText="保存"
      >
        <Form form={form} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item name="part_no7" label="零件号（7 位）" rules={[{ required: true, message: '必填' }]}>
            <Input placeholder="如 1001824" disabled={!!editing?.id} />
          </Form.Item>
          <Form.Item name="func_norm" label="设备功能（可空，空=通用）" tooltip="不同轴数机台工期不同时填，如 3 / 3+4 / 3+5">
            <Input placeholder="3 / 3+4 / 3+5" />
          </Form.Item>
          <Space size={12}>
            <Form.Item name="base_qty" label="基准数量" rules={[{ required: true, message: '必填' }]}>
              <InputNumber min={1} style={{ width: 140 }} placeholder="100" />
            </Form.Item>
            <Form.Item name="days" label="生产天数" rules={[{ required: true, message: '必填' }]}>
              <InputNumber min={0.5} step={0.5} style={{ width: 140 }} placeholder="2" />
            </Form.Item>
          </Space>
          <Space size={12}>
            <Form.Item name="setup_hours" label="调机换线（h）">
              <InputNumber min={0} step={0.5} style={{ width: 140 }} />
            </Form.Item>
            <Form.Item name="deburr_hours" label="去毛刺+缓冲（h）">
              <InputNumber min={0} step={0.5} style={{ width: 140 }} />
            </Form.Item>
          </Space>
          <Form.Item name="note" label="备注"><Input placeholder="如：含两次装夹" /></Form.Item>
        </Form>
      </Modal>
    </>
  )
}
