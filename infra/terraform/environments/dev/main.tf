# Entorno DEV — cuenta de workload "fleet-dev" dentro de la Landing Zone de AWS Control Tower.
#
# Modelo multi-cuenta:
#   - Management / Audit / Log Archive: gestionadas por Control Tower (guardrails, CloudTrail organizacional).
#   - Shared Services: bucket de estado de Terraform + pipelines (OIDC desde GitHub Actions).
#   - Workloads: fleet-dev, fleet-prod (aisladas: blast radius y facturación por entorno).
# El pipeline se autentica por OIDC en Shared Services y asume el rol de despliegue de la cuenta destino.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    timescale = {
      source  = "timescale/timescale"
      version = "~> 2.0"
    }
  }

  backend "s3" {
    bucket       = "fleet-shared-tfstate"
    key          = "fleet/dev/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true # bloqueo nativo en S3 (sin DynamoDB)
  }
}

provider "aws" {
  region = var.aws_region
  assume_role {
    role_arn     = "arn:aws:iam::${var.workload_account_id}:role/${var.deploy_role_name}"
    session_name = "terraform-fleet-dev"
  }
  default_tags {
    tags = { CostCenter = "fleet-ops", Environment = "dev" }
  }
}

# Credenciales vía variables de entorno TIMESCALE_PROJECT_ID / TIMESCALE_ACCESS_KEY / TIMESCALE_SECRET_KEY.
provider "timescale" {}

module "platform" {
  source = "../../modules/platform"

  environment              = "dev"
  aws_region               = var.aws_region
  azs                      = ["${var.aws_region}a", "${var.aws_region}b", "${var.aws_region}c"]
  vpc_cidr                 = "10.40.0.0/16"
  domain_name              = var.domain_name
  certificate_arn          = var.certificate_arn
  image_tag                = var.image_tag
  msk_broker_instance_type = "kafka.t3.small" # dev: costo mínimo
  timescale_milli_cpu      = 1000
  timescale_memory_gb      = 4
}

output "alb_dns_name" {
  value = module.platform.alb_dns_name
}

output "ecr_repositories" {
  value = module.platform.ecr_repositories
}
