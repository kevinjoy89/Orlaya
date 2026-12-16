/** Reusable status alert */
export default function StatusAlert({ status, className = "" }: any) {
  const renderMessage = (msg) => {
    const parts = msg.split(/(https?:\/\/[^\s]+)/g);
    return parts.map((part, i) =>
      /^https?:\/\//.test(part)
        ? <a key={i} href={part} target="_blank" rel="noreferrer" className="underline font-medium">{part}</a>
        : part
    );
  };

  return (
    <div className={`p-2 rounded text-sm ${className} ${status.type === "success" ? "bg-success-soft text-success" :
        status.type === "warning" ? "bg-warning-soft text-warning" :
        status.type === "info" ? "bg-info-soft text-info" :
          "bg-danger-soft text-danger"
      }`}>
      {renderMessage(status.message)}
    </div>
  );
}
