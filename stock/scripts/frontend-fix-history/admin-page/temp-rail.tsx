            ) : (
              <div className="admin-member-workspace">
                <aside className="admin-member-rail">
                  <section className="admin-member-rail__panel">
                    <div className="admin-member-rail__header">
                      <div className="admin-member-card__identity">
                        <span className="admin-member-card__avatar">{selectedMemberInitial}</span>
                        <div className="admin-member-card__copy">
                          <div className="admin-member-card__eyebrow">会员摘要</div>
                          <div className="admin-member-card__title">{detail.user.name || detail.user.email}</div>
                          <div className="admin-member-card__subtitle">{detail.user.email}</div>
                        </div>
                      </div>

                      <div className="admin-member-rail__controls">
                        <div className="admin-member-rail__control-group">
                          <span className="admin-member-rail__control-label">方案</span>
                          <Select
                            value={selectedUser.plan}
                            loading={updatingId === selectedUser.id}
                            options={[
                              { label: 'FREE', value: 'free' },
                              { label: 'PRO', value: 'pro' },
                              { label: 'MAX', value: 'max' },
                            ]}
                            onChange={value => void updateUser(selectedUser.id, { plan: value })}
                          />
                        </div>

                        <div className="admin-member-rail__control-group">
                          <span className="admin-member-rail__control-label">账号状态</span>
                          <Switch
                            checkedChildren="启用"
                            unCheckedChildren="停用"
                            checked={selectedUser.is_active}
                            loading={updatingId === selectedUser.id}
                            onChange={checked => void updateUser(selectedUser.id, { is_active: checked })}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="admin-member-rail__summary">
                      {memberRailSummary.map(item => (
                        <div key={item.label} className="admin-member-rail__summary-row">
                          <span className="admin-member-rail__summary-label">{item.label}</span>
                          <strong className="admin-member-rail__summary-value">{item.value}</strong>
                        </div>
                      ))}
                    </div>

                    <div className="admin-member-rail__stats admin-stat-grid">
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">关注名单</span>
                        <strong className="admin-stat-box__value">{formatCount(detail.watchlist.length)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">持仓名单</span>
                        <strong className="admin-stat-box__value">{formatCount(detail.portfolio.length)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">待发邮件</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedPendingEmailCount)}</strong>
                      </div>
                      <div className="admin-stat-box">
                        <span className="admin-stat-box__label">已发邮件</span>
                        <strong className="admin-stat-box__value">{formatCount(selectedSentEmailCount)}</strong>
                      </div>
                    </div>
                  </section>

                  <div className="admin-member-nav" role="tablist" aria-label="会员工作台分区">
                    {memberWorkspaceSections.map(item => (
                      <button
                        key={item.key}
                        type="button"
                        role="tab"
                        aria-selected={memberWorkspaceSection === item.key}
                        className={memberWorkspaceSection === item.key ? 'admin-member-nav__button is-active' : 'admin-member-nav__button'}
                        onClick={() => setMemberWorkspaceSection(item.key)}
                      >
                        <span className="admin-member-nav__label">{item.label}</span>
                        <span className="admin-member-nav__note">{item.note}</span>
                        <span className="admin-member-nav__badge">{item.badge}</span>
                      </button>
                    ))}
                  </div>
                </aside>
