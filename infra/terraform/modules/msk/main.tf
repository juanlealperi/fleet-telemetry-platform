# Amazon MSK (Kafka gestionado) — 3 brokers multi-AZ, TLS en tránsito, SASL/SCRAM (soportado por kafkajs).
# Se eligió MSK aprovisionado en vez de MSK Serverless porque Serverless solo admite IAM auth y el
# cliente Node (kafkajs) no la soporta de forma nativa.

variable "name" { type = string }
variable "vpc_id" { type = string }
variable "subnet_ids" { type = list(string) }
variable "client_security_group_ids" { type = list(string) }
variable "kafka_version" {
  type    = string
  default = "3.8.x"
}
variable "broker_instance_type" {
  type    = string
  default = "kafka.m7g.large"
}
variable "broker_volume_gb" {
  type    = number
  default = 500
}
variable "tags" {
  type    = map(string)
  default = {}
}

resource "aws_security_group" "msk" {
  name_prefix = "${var.name}-msk-"
  vpc_id      = var.vpc_id
  description = "MSK brokers: solo trafico SASL/SCRAM+TLS desde los servicios"

  ingress {
    description     = "Kafka SASL/SCRAM TLS"
    from_port       = 9096
    to_port         = 9096
    protocol        = "tcp"
    security_groups = var.client_security_group_ids
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = var.tags
}

resource "aws_msk_configuration" "this" {
  name              = "${var.name}-config"
  kafka_versions    = [var.kafka_version]
  server_properties = <<-EOT
    auto.create.topics.enable=false
    default.replication.factor=3
    min.insync.replicas=2
    num.partitions=12
    log.retention.hours=168
    unclean.leader.election.enable=false
  EOT
}

resource "aws_kms_key" "msk" {
  description         = "${var.name} MSK SCRAM secrets"
  enable_key_rotation = true
  tags                = var.tags
}

resource "random_password" "kafka" {
  length  = 32
  special = false
}

# MSK exige que el secreto SCRAM empiece por "AmazonMSK_" y esté cifrado con una CMK.
resource "aws_secretsmanager_secret" "scram" {
  name       = "AmazonMSK_${var.name}"
  kms_key_id = aws_kms_key.msk.key_id
  tags       = var.tags
}

resource "aws_secretsmanager_secret_version" "scram" {
  secret_id     = aws_secretsmanager_secret.scram.id
  secret_string = jsonencode({ username = "fleet-services", password = random_password.kafka.result })
}

resource "aws_msk_cluster" "this" {
  cluster_name           = var.name
  kafka_version          = var.kafka_version
  number_of_broker_nodes = length(var.subnet_ids)

  broker_node_group_info {
    instance_type   = var.broker_instance_type
    client_subnets  = var.subnet_ids
    security_groups = [aws_security_group.msk.id]
    storage_info {
      ebs_storage_info {
        volume_size = var.broker_volume_gb
      }
    }
  }

  configuration_info {
    arn      = aws_msk_configuration.this.arn
    revision = aws_msk_configuration.this.latest_revision
  }

  client_authentication {
    sasl {
      scram = true
    }
  }

  encryption_info {
    encryption_in_transit {
      client_broker = "TLS"
      in_cluster    = true
    }
  }

  open_monitoring {
    prometheus {
      jmx_exporter {
        enabled_in_broker = true
      }
      node_exporter {
        enabled_in_broker = true
      }
    }
  }

  tags = var.tags
}

resource "aws_msk_scram_secret_association" "this" {
  cluster_arn     = aws_msk_cluster.this.arn
  secret_arn_list = [aws_secretsmanager_secret.scram.arn]
  depends_on      = [aws_secretsmanager_secret_version.scram]
}

output "bootstrap_brokers_sasl_scram" {
  value = aws_msk_cluster.this.bootstrap_brokers_sasl_scram
}

output "scram_secret_arn" {
  value = aws_secretsmanager_secret.scram.arn
}

output "kms_key_arn" {
  value = aws_kms_key.msk.arn
}
