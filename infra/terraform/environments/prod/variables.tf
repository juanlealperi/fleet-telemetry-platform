variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "workload_account_id" {
  description = "ID de la cuenta de workload (Control Tower) donde se despliega el entorno."
  type        = string
}

variable "deploy_role_name" {
  description = "Rol de despliegue en la cuenta de workload (confía en el rol OIDC de Shared Services)."
  type        = string
  default     = "fleet-terraform-deployer"
}

variable "domain_name" {
  type = string
}

variable "certificate_arn" {
  type = string
}

variable "image_tag" {
  type = string
}
