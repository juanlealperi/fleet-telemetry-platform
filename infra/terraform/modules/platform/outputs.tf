output "alb_dns_name" {
  value = aws_lb.this.dns_name
}

output "ecr_repositories" {
  value = { for k, r in aws_ecr_repository.this : k => r.repository_url }
}

output "kafka_bootstrap_brokers" {
  value = module.msk.bootstrap_brokers_sasl_scram
}

output "secrets_to_populate" {
  description = "Secretos cuyo valor se carga fuera de Terraform."
  value = {
    anthropic_api_key = aws_secretsmanager_secret.anthropic_api_key.name
    ingest_api_key    = aws_secretsmanager_secret.ingest_api_key.name
  }
}
