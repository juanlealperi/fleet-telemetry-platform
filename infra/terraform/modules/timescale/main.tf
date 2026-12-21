# TimescaleDB gestionado (Timescale Cloud sobre AWS, misma región).
# Amazon RDS/Aurora NO soportan la extensión timescaledb; las alternativas evaluadas fueron:
#   1) Timescale Cloud (elegida): gestionado, compresión/tiering a S3, HA y PITR; conexión privada por VPC peering.
#   2) Autogestionado en EC2/EKS: más control, pero backups, HA y upgrades quedan a cargo del equipo.

terraform {
  required_providers {
    timescale = {
      source  = "timescale/timescale"
      version = "~> 2.0"
    }
  }
}

variable "name" { type = string }
variable "milli_cpu" {
  type    = number
  default = 2000
}
variable "memory_gb" {
  type    = number
  default = 8
}
variable "region_code" {
  type    = string
  default = "us-east-1"
}
variable "enable_ha_replica" {
  type    = bool
  default = true
}

resource "timescale_service" "this" {
  name                      = var.name
  milli_cpu                 = var.milli_cpu
  memory_gb                 = var.memory_gb
  region_code               = var.region_code
  enable_ha_replica         = var.enable_ha_replica
  connection_pooler_enabled = true
}

output "hostname" {
  value = timescale_service.this.hostname
}

output "port" {
  value = timescale_service.this.port
}

output "username" {
  value = timescale_service.this.username
}

output "password" {
  value     = timescale_service.this.password
  sensitive = true
}
