 
-- 存储小程序用户基础信息，openid 为微信唯一标识，作为其他表的关联键
-- ============================================================
CREATE TABLE WeChatMiniProgram.dbo.WalletNoteUser (
    id            INT IDENTITY(1,1) PRIMARY KEY,   -- 用户唯一标识（主键，自增）
    openid        VARCHAR(64)   NOT NULL,           -- 微信唯一标识，登录鉴权用（唯一索引）
    nick_name     NVARCHAR(32)  NULL,               -- 用户昵称
    avatar_id     INT           NULL 
                  CONSTRAINT DF_User_avatar DEFAULT 1,  -- 头像编号，默认 1
    register_time DATETIME2(0)  NOT NULL 
                  CONSTRAINT DF_User_reg DEFAULT (SYSDATETIME()),  -- 注册时间，默认当前时间
    status        TINYINT       NOT NULL 
                  CONSTRAINT DF_User_status DEFAULT 1              -- 账号状态 1正常 0禁用，默认正常
                  CONSTRAINT CK_User_status CHECK (status IN (0,1)), -- 状态只能为 0 或 1
    remark        NVARCHAR(128) NULL,               -- 备注
    avatar_url        NVARCHAR(255) NULL,               -- 头像
    CONSTRAINT UQ_WalletNoteUser_openid UNIQUE (openid)  -- ★ 改名，避免与其他表的约束名冲突
);


 
-- 存储每个用户的支付/收款方式（银行卡、微信、支付宝…）
-- 每种方式有独立图标，icon_id 对应"方式图标资源库"
-- direction：1=支出方式 2=收入方式
-- ============================================================
CREATE TABLE WeChatMiniProgram.dbo.WalletNotePaymentMethod (
    id         INT IDENTITY(1,1) PRIMARY KEY,       -- 方式唯一标识（主键，自增）
    openid     VARCHAR(64)  NOT NULL,               -- 微信唯一标识，关联 WalletNoteUser.openid
    direction  TINYINT      NOT NULL 
               CHECK (direction IN (1,2)),          -- 方向 1支出方式 2收入方式
    name       NVARCHAR(50) NOT NULL,               -- 方式名称（银行卡、微信、支付宝…）
    icon_id    INT          NULL,                   -- 方式图标编号（对应方式图标资源库，NULL 表示无图标）
    sort_order INT          NOT NULL DEFAULT 0,     -- 排序序号，数值越小越靠前，默认 0
    status     TINYINT      NOT NULL DEFAULT 1 
               CHECK (status IN (0,1)),             -- 启用状态 1启用 0停用，默认 1 启用
    CONSTRAINT FK_PM_User FOREIGN KEY (openid)      -- 外键：openid 关联用户表
        REFERENCES WeChatMiniProgram.dbo.WalletNoteUser(openid)
        ON DELETE CASCADE                           -- 删除用户时级联删除其方式字典
);


 
-- 存储每个用户的交易类别（购物、餐饮、工资…）
-- 每个类别有独立图标，icon_id 对应"类别图标资源库"
-- direction：1=支出类别 2=收入类别
-- ============================================================
CREATE TABLE WeChatMiniProgram.dbo.WalletNoteCategory (
    id         INT IDENTITY(1,1) PRIMARY KEY,       -- 类别唯一标识（主键，自增）
    openid     VARCHAR(64)  NOT NULL,               -- 微信唯一标识，关联 WalletNoteUser.openid
    direction  TINYINT      NOT NULL 
               CHECK (direction IN (1,2)),          -- 方向 1支出类别 2收入类别
    name       NVARCHAR(50) NOT NULL,               -- 类别名称（购物、娱乐、工资…）
    icon_id    INT          NULL,                   -- 类别图标编号（对应类别图标资源库，NULL 表示无图标）
    sort_order INT          NOT NULL DEFAULT 0,     -- 排序序号，数值越小越靠前，默认 0
    status     TINYINT      NOT NULL DEFAULT 1 
               CHECK (status IN (0,1)),             -- 启用状态 1启用 0停用，默认 1 启用
    CONSTRAINT FK_Cat_User FOREIGN KEY (openid)     -- 外键：openid 关联用户表
        REFERENCES WeChatMiniProgram.dbo.WalletNoteUser(openid)
        ON DELETE CASCADE                           -- 删除用户时级联删除其类别字典
);


  CREATE TABLE WeChatMiniProgram.dbo.WalletNoteShareRequest (
    id            INT IDENTITY(1,1) PRIMARY KEY,
    owner_openid  VARCHAR(64)  NOT NULL,   -- 被申请人（账单主人）
    requester_openid VARCHAR(64) NOT NULL, -- 申请人
    status        TINYINT      NOT NULL DEFAULT 0
                  CONSTRAINT CK_Req_status CHECK (status IN (0,1,2)), -- 0 待审批 1 已通过 2 已拒绝
    message       NVARCHAR(200) NULL,      -- 申请附言
    created_at    DATETIME2(0) NOT NULL CONSTRAINT DF_Req_created DEFAULT (SYSDATETIME()),
    handled_at    DATETIME2(0) NULL,       -- 审批时间
    CONSTRAINT UQ_Req_pair UNIQUE (owner_openid, requester_openid), -- 同一对只能有一条（重复申请走更新）
    CONSTRAINT FK_Req_Owner FOREIGN KEY (owner_openid)
      REFERENCES WeChatMiniProgram.dbo.WalletNoteUser(openid) ON DELETE CASCADE,
    CONSTRAINT FK_Req_Requester FOREIGN KEY (requester_openid)
      REFERENCES WeChatMiniProgram.dbo.WalletNoteUser(openid)
  );


 
-- 存储每一笔收入/支出明细，关联用户 openid，删除用户时级联删除
-- 支付方式与类别通过 ID 关联对应字典表
-- ============================================================
CREATE TABLE WeChatMiniProgram.dbo.WalletNoteList (
    id                 INT IDENTITY(1,1) PRIMARY KEY,  -- 交易ID（主键，自增）
    openid             VARCHAR(64)   NOT NULL,          -- 微信唯一标识，关联 WalletNoteUser.openid
    direction          TINYINT       NOT NULL 
                       CHECK (direction IN (1,2)),      -- 方向 1支出 2收入
    payment_method_id  INT           NULL,              -- 支付方式ID，关联 WalletNotePaymentMethod.id
    category_id        INT           NULL,              -- 交易类别ID，关联 WalletNoteCategory.id
    amount             DECIMAL(18,2) NOT NULL 
                       CHECK (amount > 0),              -- 交易金额，DECIMAL 保证精度，必须大于 0
    transaction_date   DATE          NOT NULL,          -- 交易日期
    note               NVARCHAR(500) NULL,              -- 额外备注或说明（单条备注，500 字足够；如需超长文本再改 MAX）
    created_at         DATETIME2(0)  NOT NULL 
                       CONSTRAINT DF_List_created DEFAULT (SYSDATETIME()), -- 创建时间，默认当前时间
    updated_at         DATETIME2(0)  NOT NULL 
                       CONSTRAINT DF_List_updated DEFAULT (SYSDATETIME()), -- 更新时间，默认当前时间（更新时需应用层显式赋值）
    is_deleted         BIT           NOT NULL 
                       CONSTRAINT DF_List_del DEFAULT 0,                    -- 软删除标记 0未删 1已删，默认 0
    CONSTRAINT FK_List_User FOREIGN KEY (openid)        -- 外键：关联用户表 openid
        REFERENCES WeChatMiniProgram.dbo.WalletNoteUser(openid)
        ON DELETE CASCADE                               -- 删除用户时级联删除其全部账单明细
);

-- 按用户+交易日期查询账单（最高频操作）
CREATE INDEX IX_List_openid_date 
    ON WeChatMiniProgram.dbo.WalletNoteList(openid, transaction_date DESC)
    INCLUDE (direction, amount, category_id);

-- 按用户+类别+方向做分类统计
CREATE INDEX IX_List_openid_cat  
    ON WeChatMiniProgram.dbo.WalletNoteList(openid, category_id, direction);
    