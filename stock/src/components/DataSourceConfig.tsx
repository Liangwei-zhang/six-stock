import React, { useState } from 'react';
import { Button, Divider, Modal, Space, Switch, Tag, Tooltip, Typography } from 'antd';
import { DatabaseOutlined } from '@ant-design/icons';
import { dataSourceRegistry } from '../core/data-source-registry';
import { getDesktopAssetTypeLabel } from '../utils/desktopLabels';

const { Text, Title } = Typography;

interface Props {
  onUpdate?: () => void;
}

const assetTypeColors: Record<string, string> = {
  crypto: 'gold',
  equity: 'green',
  etf: 'cyan',
  futures: 'orange',
  index: 'purple',
  other: 'default',
};

export const DataSourceConfig: React.FC<Props> = ({ onUpdate }) => {
  const [open, setOpen] = useState(false);
  const adapters = dataSourceRegistry.listAdapters();

  return (
    <>
      <Tooltip title="資料來源設定">
        <Button size="small" icon={<DatabaseOutlined />} onClick={() => setOpen(true)}>
          資料來源
        </Button>
      </Tooltip>

      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        footer={
          <Button type="primary" onClick={() => setOpen(false)}>
            關閉
          </Button>
        }
        title={
          <Space>
            <DatabaseOutlined />
            <span>資料來源設定</span>
          </Space>
        }
        width={520}
      >
        <Title level={5} style={{ marginBottom: 12 }}>
          已註冊的適配器
        </Title>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {adapters.map((adapter) => (
            <div
              key={adapter.id}
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                border: `1px solid ${
                  adapter.disabled ? 'rgba(93, 187, 123, 0.14)' : 'rgba(93, 187, 123, 0.22)'
                }`,
                background: adapter.disabled ? '#f7fbf8' : '#ffffff',
                opacity: adapter.disabled ? 0.55 : 1,
                transition: 'all .15s',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <Text strong style={{ fontSize: 13 }}>
                    {adapter.name}
                  </Text>
                  <Tag style={{ marginLeft: 8, fontSize: 10 }}>優先級 {adapter.priority}</Tag>
                </div>
                <Switch
                  size="small"
                  checked={!adapter.disabled}
                  onChange={(enabled) => {
                    dataSourceRegistry.setDisabled(adapter.id, !enabled);
                    onUpdate?.();
                  }}
                />
              </div>

              <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {adapter.assetTypes.map((assetType) => (
                  <Tag
                    key={assetType}
                    color={assetTypeColors[assetType] ?? 'default'}
                    style={{ fontSize: 10, margin: 0 }}
                  >
                    {getDesktopAssetTypeLabel(assetType)}
                  </Tag>
                ))}
              </div>
            </div>
          ))}
        </div>

        <Divider style={{ margin: '16px 0' }} />

        <Title level={5} style={{ marginBottom: 8 }}>
          自動降級鏈路
        </Title>
        <div style={{ fontSize: 12, color: '#5f7a6a', lineHeight: 1.7 }}>
          <div>
            <strong style={{ color: '#183024' }}>加密貨幣</strong>：Binance → Yahoo
          </div>
          <div>
            <strong style={{ color: '#183024' }}>美股 / ETF / 指數</strong>：Polygon → Yahoo
          </div>
          <div>
            <strong style={{ color: '#183024' }}>其他資產</strong>：Yahoo
          </div>
          <div style={{ marginTop: 8, color: '#7b9586' }}>
            所有請求都會先讀取本地快取，失敗後再自動降級到下一個資料來源。
          </div>
        </div>
      </Modal>
    </>
  );
};
