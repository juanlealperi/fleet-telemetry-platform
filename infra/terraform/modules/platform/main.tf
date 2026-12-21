# Plataforma completa de un entorno (dev/prod) dentro de UNA cuenta de workload de Control Tower.
#
#   Internet ─► ALB (HTTPS) ─┬─► web            (/)
#                            ├─► ingestion-api  (/v1/telemetry/*)
#                            └─► fleet-api      (/v1/*  incl. SSE /v1/stream)
#   fleet-api ──Service Connect──► ai-agent (privado)       telemetry-processor (sin LB)
#   servicios ──► MSK (SASL/SCRAM+TLS)   servicios ──► Timescale Cloud (TLS)

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
    timescale = {
      source  = "timescale/timescale"
      version = "~> 2.0"
    }
  }
}

locals {
  name = "fleet-${var.environment}"
  tags = merge(var.tags, { Project = "fleet-telemetry", Environment = var.environment, ManagedBy = "terraform" })
  services = {
    ingestion-api       = { port = 4001, cpu = 512, memory = 1024, min = 2, max = 20 }
    telemetry-processor = { port = null, cpu = 1024, memory = 2048, min = 2, max = 12 } # max = particiones
    fleet-api           = { port = 4000, cpu = 512, memory = 1024, min = 2, max = 10 }
    ai-agent            = { port = 4002, cpu = 512, memory = 1024, min = 1, max = 4 }
    web                 = { port = 3000, cpu = 256, memory = 512, min = 2, max = 6 }
  }
}

# ------------------------------------------------------------------ Red
module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.0"

  name               = local.name
  cidr               = var.vpc_cidr
  azs                = var.azs
  private_subnets    = [for i, _ in var.azs : cidrsubnet(var.vpc_cidr, 4, i)]
  public_subnets     = [for i, _ in var.azs : cidrsubnet(var.vpc_cidr, 8, 200 + i)]
  enable_nat_gateway = true
  single_nat_gateway = var.environment != "prod" # prod: un NAT por AZ (sin punto único de fallo)
  tags               = local.tags
}

resource "aws_security_group" "alb" {
  name_prefix = "${local.name}-alb-"
  vpc_id      = module.vpc.vpc_id
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = local.tags
}

resource "aws_security_group" "services" {
  name_prefix = "${local.name}-svc-"
  vpc_id      = module.vpc.vpc_id
  ingress {
    description     = "ALB -> servicios"
    from_port       = 3000
    to_port         = 4002
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  ingress {
    description = "Service Connect entre servicios"
    from_port   = 3000
    to_port     = 4002
    protocol    = "tcp"
    self        = true
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = local.tags
}

# ------------------------------------------------------------------ Datos y eventos
module "msk" {
  source                    = "../msk"
  name                      = local.name
  vpc_id                    = module.vpc.vpc_id
  subnet_ids                = slice(module.vpc.private_subnets, 0, 3)
  client_security_group_ids = [aws_security_group.services.id]
  broker_instance_type      = var.msk_broker_instance_type
  tags                      = local.tags
}

module "timescale" {
  source            = "../timescale"
  name              = local.name
  region_code       = var.aws_region
  milli_cpu         = var.timescale_milli_cpu
  memory_gb         = var.timescale_memory_gb
  enable_ha_replica = var.environment == "prod"
}

resource "aws_secretsmanager_secret" "database_url" {
  name = "${local.name}/database-url"
  tags = local.tags
}

resource "aws_secretsmanager_secret_version" "database_url" {
  secret_id     = aws_secretsmanager_secret.database_url.id
  secret_string = "postgres://${module.timescale.username}:${module.timescale.password}@${module.timescale.hostname}:${module.timescale.port}/tsdb?sslmode=require"
}

# Valores cargados fuera de Terraform (no quedan en el state): consola/CLI o pipeline de secretos.
resource "aws_secretsmanager_secret" "anthropic_api_key" {
  name = "${local.name}/anthropic-api-key"
  tags = local.tags
}

resource "aws_secretsmanager_secret" "ingest_api_key" {
  name = "${local.name}/ingest-api-key"
  tags = local.tags
}

# ------------------------------------------------------------------ Cómputo
resource "aws_ecr_repository" "this" {
  for_each             = local.services
  name                 = "fleet/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  tags = local.tags
}

resource "aws_ecs_cluster" "this" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enhanced"
  }
  tags = local.tags
}

resource "aws_service_discovery_http_namespace" "this" {
  name = "${local.name}.internal"
  tags = local.tags
}

resource "aws_lb" "this" {
  name                       = local.name
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.alb.id]
  subnets                    = module.vpc.public_subnets
  idle_timeout               = 300 # conexiones SSE de larga duración
  drop_invalid_header_fields = true
  tags                       = local.tags
}

resource "aws_lb_target_group" "http" {
  for_each    = { for k, v in local.services : k => v if contains(["web", "ingestion-api", "fleet-api"], k) }
  name        = substr("${local.name}-${each.key}", 0, 32)
  port        = each.value.port
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = module.vpc.vpc_id
  health_check {
    path    = each.key == "web" ? "/" : "/health/ready"
    matcher = "200"
  }
  deregistration_delay = 30
  tags                 = local.tags
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.http["web"].arn
  }
}

resource "aws_lb_listener_rule" "ingestion" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 10
  condition {
    path_pattern {
      values = ["/v1/telemetry/*"]
    }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.http["ingestion-api"].arn
  }
}

resource "aws_lb_listener_rule" "fleet_api" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 20
  condition {
    path_pattern {
      values = ["/v1/*"]
    }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.http["fleet-api"].arn
  }
}

locals {
  kafka_env = {
    KAFKA_BROKERS = module.msk.bootstrap_brokers_sasl_scram
    KAFKA_SSL     = "true"
  }
  kafka_secrets = {
    KAFKA_SASL_USERNAME = "${module.msk.scram_secret_arn}:username::"
    KAFKA_SASL_PASSWORD = "${module.msk.scram_secret_arn}:password::"
  }
  service_config = {
    ingestion-api = {
      environment = merge(local.kafka_env, { PORT = "4001" })
      secrets     = merge(local.kafka_secrets, { INGEST_API_KEY = aws_secretsmanager_secret.ingest_api_key.arn })
    }
    telemetry-processor = {
      environment = merge(local.kafka_env, { STOPPED_ALERT_MINUTES = "20", SPEED_LIMIT_KMH = "90" })
      secrets     = merge(local.kafka_secrets, { DATABASE_URL = aws_secretsmanager_secret.database_url.arn })
    }
    fleet-api = {
      environment = merge(local.kafka_env, { PORT = "4000", AI_AGENT_URL = "http://ai-agent:4002", CORS_ORIGINS = "https://${var.domain_name}" })
      secrets     = merge(local.kafka_secrets, { DATABASE_URL = aws_secretsmanager_secret.database_url.arn })
    }
    ai-agent = {
      environment = { PORT = "4002", FLEET_API_URL = "http://fleet-api:4000", LLM_PROVIDER = "anthropic", ANTHROPIC_MODEL = var.anthropic_model }
      secrets     = { ANTHROPIC_API_KEY = aws_secretsmanager_secret.anthropic_api_key.arn }
    }
    web = {
      environment = { PORT = "3000" }
      secrets     = {}
    }
  }
}

module "service" {
  source   = "../ecs-service"
  for_each = local.services

  name                          = each.key
  cluster_arn                   = aws_ecs_cluster.this.arn
  cluster_name                  = aws_ecs_cluster.this.name
  image                         = "${aws_ecr_repository.this[each.key].repository_url}:${var.image_tag}"
  cpu                           = each.value.cpu
  memory                        = each.value.memory
  container_port                = each.value.port
  environment                   = local.service_config[each.key].environment
  secrets                       = local.service_config[each.key].secrets
  subnet_ids                    = module.vpc.private_subnets
  security_group_ids            = [aws_security_group.services.id]
  target_group_arn              = try(aws_lb_target_group.http[each.key].arn, null)
  service_connect_namespace_arn = aws_service_discovery_http_namespace.this.arn
  desired_count                 = each.value.min
  min_count                     = each.value.min
  max_count                     = each.value.max
  tags                          = local.tags
}
