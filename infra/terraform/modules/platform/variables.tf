variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment debe ser dev, staging o prod."
  }
}

variable "aws_region" { type = string }

variable "azs" {
  type = list(string)
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "domain_name" {
  description = "Dominio público del portal (CORS y certificado)."
  type        = string
}

variable "certificate_arn" {
  description = "Certificado ACM para el listener HTTPS del ALB."
  type        = string
}

variable "image_tag" {
  description = "Tag inmutable de las imágenes (git SHA) publicado por CI."
  type        = string
}

variable "msk_broker_instance_type" {
  type    = string
  default = "kafka.m7g.large"
}

variable "timescale_milli_cpu" {
  type    = number
  default = 2000
}

variable "timescale_memory_gb" {
  type    = number
  default = 8
}

variable "anthropic_model" {
  type    = string
  default = "claude-opus-5-5"
}

variable "tags" {
  type    = map(string)
  default = {}
}
