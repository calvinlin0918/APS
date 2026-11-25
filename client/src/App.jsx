import React, { useEffect, useState, useCallback } from 'react'
import { Layout, Tabs, Button, Space, Statistic, Card, Row, Col, message, Tag, Typography } from 'antd'
import { get, post } from './api.js'
import Machines from './pages/Machines.jsx'
import Durations from './pages/Durations.jsx'
import Pool from './pages/Pool.jsx'
import Schedule from './pages/Schedule.jsx'

const { Header, Content } = Layout
const { Text } = Typography

export default function App() {
  const [ov, setOv] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [tab, setTab] = useState(() => (window.location.hash || '#machines').slice(1))
  const [refreshKey, setRefreshKey] = useState(0)

  const load = useCallback(async () => {
    try {
      setOv(await get('/overview'))
    } catch (e) {
      message.error(`读取失败：${e.message}`)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const sync = async () => {
    setSyncing(true)
    try {
      const r = await post('/sync', { kind: 'all' })
      const m = r.out?.machines, c = r.out?.craft, p = r.out?.pool
      message.success(`同步完成：机台 ${m?.ok ?? 0}、工艺零件 ${c?.parts ?? 0}（工序 ${c?.opTotal ?? 0}）、订单池 ${p?.ok ?? 0}/${p?.total ?? 0} 可排`)
      await load()
      setRefreshKey((k) => k + 1)
    } catch (e) {
      message.error(`同步失败：${e.message}`)
    } finally {
      setSyncing(false)
    }
  }

  return (
    <Layout style={{ minHeight: '100vh', background: '#f5f6f8' }}>
      <Header style={{ background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px' }}>
        <Space size={12}>
          <Text style={{ color: '#fff', fontSize: 15, fontWeight: 500 }}>APS 排单系统</Text>
          <Tag color="blue">M1 数据接入</Tag>
        </Space>
        <Space>
          <Text style={{ color: '#94a3b8', fontSize: 12 }}>
            {ov?.sources?.parts?.replace(/^.*\//, '')} · {ov?.sources?.craft?.replace(/^.*\//, '')}
          </Text>
          <Button type="primary" loading={syncing} onClick={sync}>同步源数据</Button>
        </Space>
      </Header>

      <Content style={{ padding: '16px 20px 40px' }}>
        <Row gutter={12} style={{ marginBottom: 12 }}>
          <Col span={4}><Card size="small"><Statistic title="机台" value={ov?.machines ?? 0} suffix={ov?.machines_off ? `（屏蔽 ${ov.machines_off}）` : ''} /></Card></Col>
          <Col span={4}><Card size="small"><Statistic title="订单池" value={ov?.pool_total ?? 0} /></Card></Col>
          <Col span={4}><Card size="small"><Statistic title="可排" value={ov?.pool_ready ?? 0} valueStyle={{ color: '#12805c' }} /></Card></Col>
          <Col span={4}><Card size="small"><Statistic title="被阻断" value={ov?.pool_blocked ?? 0} valueStyle={{ color: '#c0392b' }} /></Card></Col>
          <Col span={4}><Card size="small"><Statistic title="已录工期" value={ov?.durations ?? 0} /></Card></Col>
          <Col span={4}><Card size="small"><Statistic title="缺设备功能工序" value={ov?.craft_ops_nofunc ?? 0} valueStyle={{ color: '#a15c00' }} /></Card></Col>
        </Row>

        <Tabs
          activeKey={tab}
          onChange={(k) => { setTab(k); window.history.replaceState(null, '', `#${k}`) }}
          items={[
            { key: 'machines', label: '设备与开关', children: <Machines onChanged={load} /> },
            { key: 'durations', label: '工期录入', children: <Durations onChanged={load} /> },
            { key: 'pool', label: '订单池', children: <Pool /> },
            { key: 'schedule', label: '排产', children: <Schedule onRan={load} /> },
          ]}
        />
        <div style={{ display: 'none' }}>{refreshKey}</div>
      </Content>
    </Layout>
  )
}
