variable "region" {
  description = "AWS region. ap-southeast-1 (Singapore) is the closest region to Manila."
  type        = string
  default     = "ap-southeast-1"
}

variable "owner" {
  description = "Your name, added as a tag on every resource."
  type        = string
  default     = "roberto-santos"
}

variable "instance_type" {
  description = "Free-tier eligible instance type. Check which type your account's free tier covers."
  type        = string
  default     = "t3.micro"
}

variable "ssh_public_key_path" {
  description = "Path to the SSH public key used to log in to the node."
  type        = string
  default     = "~/.ssh/id_ed25519.pub"
}

variable "admin_cidr" {
  description = "Your public IP in CIDR form (e.g. 203.0.113.10/32). Only this address may reach SSH and the Kubernetes API."
  type        = string

  validation {
    condition     = can(cidrhost(var.admin_cidr, 0)) && var.admin_cidr != "0.0.0.0/0"
    error_message = "admin_cidr must be a valid CIDR and must not be 0.0.0.0/0."
  }
}

variable "budget_alert_email" {
  description = "If set, creates a USD 5 monthly AWS Budget that emails you at 80% of forecast spend."
  type        = string
  default     = ""
}
