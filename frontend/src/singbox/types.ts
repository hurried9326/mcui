export type SingboxItem = Record<string, any>;

export interface SingboxEndpoint extends SingboxItem {
  type: string;
  tag: string;
}

export interface SingboxOutbound extends SingboxItem {
  type: string;
  tag: string;
  server?: string;
  server_port?: number;
  detour?: string;
  outbounds?: string[];
}

export interface SingboxRouteRule extends SingboxItem {
  action?: string;
  outbound?: string;
  inbound?: string[];
  auth_user?: string[];
  protocol?: string[];
  network?: string[];
  domain?: string[];
  domain_suffix?: string[];
  domain_keyword?: string[];
  ip_cidr?: string[];
  source_ip_cidr?: string[];
  ip_is_private?: boolean;
  port?: number[];
  port_range?: string[];
  rule_set?: string[];
  invert?: boolean;
}

export interface SingboxRouteConfig extends SingboxItem {
  rules?: SingboxRouteRule[];
  final?: string;
  auto_detect_interface?: boolean;
  default_domain_resolver?: string;
}

export interface SingboxRuleSet extends SingboxItem {
  tag: string;
  type: 'local' | 'remote';
  format?: 'binary' | 'source';
  url?: string;
  path?: string;
  download_detour?: string;
  update_interval?: string;
}

export interface SingboxDnsServer extends SingboxItem {
  tag: string;
  type?: string;
  server?: string;
  server_port?: number;
  address?: string;
  detour?: string;
}

export interface SingboxDnsConfig extends SingboxItem {
  servers?: SingboxDnsServer[];
  rules?: SingboxItem[];
  final?: string;
  strategy?: string;
  disable_cache?: boolean;
  independent_cache?: boolean;
}

export interface SingboxTemplateState {
  endpoints: SingboxEndpoint[];
  outbounds: SingboxOutbound[];
  route: SingboxRouteConfig;
  dns: SingboxDnsConfig;
  ruleSet: SingboxRuleSet[];
}
