output "public_ip" {
  description = "Public IP of the k3s node."
  value       = aws_instance.node.public_ip
}

output "ssh" {
  description = "SSH command for the node."
  value       = "ssh ec2-user@${aws_instance.node.public_ip}"
}

output "app_url" {
  description = "Where the API answers once deployed."
  value       = "http://${aws_instance.node.public_ip}/docs"
}
